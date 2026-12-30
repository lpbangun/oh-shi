/**
 * X (Twitter) signals through Treg's getxapi search ($0.00033 a page of ~20).
 *
 * Two query families, both with -filter:replies (without it, 14 of 20 results
 * in testing were replies):
 * 1. Keyword sweeps for founders posting about hiring or raises.
 * 2. Company-account batches: (from:a OR from:b ...) up to 20 handles a query.
 *
 * A cheap rules pass drops obvious non-signals before anything reaches the
 * LLM, and the LLM sees posts in batches of 20 to keep token cost down.
 */
import { completeJson, type LlmDeps } from "./llm";
import { amountUsdFromText, roundTypeFromText, type RaiseRecord } from "./raises";

export type XPost = {
  id: string;
  url: string;
  text: string;
  authorHandle: string;
  authorName: string;
  authorBio: string;
  authorWebsite: string | null;
  postedAt: string;
  links: string[];
  isReply: boolean;
  /** How many replies or comments the post has, when the search says so. */
  replies?: number | null;
};

export type XPostClass = {
  id: string;
  kind: "hiring" | "raise" | "other";
  roles: string[];
  companyName: string | null;
  confidence: number;
  classifier: "rules" | "llm";
  /** ISO country of the company or role, when the LLM can tell. */
  country?: string | null;
  /** Hiring posts: strong = the employer itself, named, with a role or jobs link. */
  lead?: "strong" | "weak" | null;
  leadReason?: string | null;
};

/** LLMs reply on 0-1 or 0-100; store 0-100. */
export function confidence100(value: unknown, fallback = 50) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.round(Math.max(0, Math.min(100, parsed > 0 && parsed <= 1 ? parsed * 100 : parsed)));
}

/** US/Canada focus: drop only when a country is known and outside both. */
export function outsideUsCanada(country: string | null | undefined) {
  return Boolean(country) && !/^(US|CA)$/i.test(country!);
}

/** A count from a search result, or null when the provider gives none. */
export const countOf = (...values: unknown[]) => {
  const value = values.find((item) => typeof item === "number" && Number.isInteger(item) && item >= 0);
  return typeof value === "number" ? value : null;
};

/** A founder's personal site is not the company's domain. */
export function domainMatchesCompany(domain: string | null, companyName: string | null) {
  if (!domain) return null;
  if (!companyName) return domain;
  const root = domain.split(".")[0].replace(/[^a-z0-9]/g, "");
  const name = companyName.toLowerCase().replace(/\b(inc|labs?|ai|hq|technologies|the)\b/g, "").replace(/[^a-z0-9]/g, "");
  if (root.length < 3 || name.length < 3) return null;
  return root.includes(name) || name.includes(root) ? domain : null;
}

export const X_KEYWORD_QUERIES = [
  `("we're hiring" OR "we are hiring" OR "now hiring") (startup OR founding OR "series a" OR seed) lang:en -filter:replies -filter:retweets`,
  `("founding engineer" OR "first engineer" OR "founding designer" OR "first hire") (hiring OR join OR dm) lang:en -filter:replies -filter:retweets`,
  `("join us" OR "come work with us" OR "join our team") (startup OR yc OR "series a") lang:en -filter:replies -filter:retweets`,
  `("we raised" OR "excited to announce our" OR "announcing our") ("pre-seed" OR seed OR "series a" OR "series b") lang:en -filter:replies -filter:retweets`,
];

export function handleBatchQueries(handles: string[], sinceDate: string, batchSize = 20) {
  const clean = [...new Set(handles.map((handle) => handle.replace(/^@/, "").trim()).filter((handle) => /^[A-Za-z0-9_]{1,15}$/.test(handle)))].sort();
  const queries: string[] = [];
  for (let index = 0; index < clean.length; index += batchSize) {
    const group = clean.slice(index, index + batchSize).map((handle) => `from:${handle}`).join(" OR ");
    queries.push(`(${group}) -filter:replies since:${sinceDate}`);
  }
  return queries;
}

type RawTweet = {
  id?: string; url?: string; text?: string; createdAt?: string; isReply?: boolean;
  entities?: { urls?: Array<{ expanded_url?: string }> };
  author?: { userName?: string; name?: string; description?: string; website?: string | null };
};

export function parseGetXApiSearch(payload: unknown): { posts: XPost[]; nextCursor: string | null } {
  const data = payload as { tweets?: RawTweet[]; next_cursor?: string; has_more?: boolean };
  const posts: XPost[] = [];
  for (const tweet of data?.tweets || []) {
    if (!tweet?.id || !tweet.text || !tweet.author?.userName) continue;
    const posted = Date.parse(tweet.createdAt || "");
    posts.push({
      id: String(tweet.id),
      url: tweet.url || `https://x.com/${tweet.author.userName}/status/${tweet.id}`,
      text: tweet.text,
      authorHandle: tweet.author.userName,
      authorName: tweet.author.name || tweet.author.userName,
      authorBio: tweet.author.description || "",
      authorWebsite: tweet.author.website || null,
      postedAt: Number.isFinite(posted) ? new Date(posted).toISOString() : new Date(0).toISOString(),
      links: (tweet.entities?.urls || []).map((item) => item.expanded_url || "").filter((link) => /^https:\/\//.test(link)),
      isReply: Boolean(tweet.isReply),
    });
  }
  return { posts, nextCursor: data?.has_more && data.next_cursor ? data.next_cursor : null };
}

type RoutedPost = {
  id?: string | number; url?: string; text?: string; created?: string; created_at?: string; is_reply?: boolean; is_repost?: boolean; replies?: number; reply_count?: number;
  author?: string | { username?: string; userName?: string; name?: string; description?: string; website?: string | null };
  author_name?: string; author_description?: string; author_website?: string | null; urls?: string[]; links?: string[];
};

/**
 * Treg's routed X search (`treg.x.search.posts[:free]`): {output: {posts, next_cursor}}.
 * Reposts are dropped: they repeat someone else's post.
 */
export function parseRoutedXSearch(payload: unknown): { posts: XPost[]; nextCursor: string | null } {
  const root = payload as { output?: { posts?: RoutedPost[]; next_cursor?: string | null }; posts?: RoutedPost[]; next_cursor?: string | null };
  const output = root?.output || root;
  const posts: XPost[] = [];
  for (const raw of output?.posts || []) {
    const author = typeof raw?.author === "object" && raw.author ? raw.author : null;
    const handle = String((typeof raw?.author === "string" ? raw.author : author?.userName || author?.username) || "").replace(/^@/, "");
    if (!raw?.id || !raw.text || !handle || raw.is_repost || /^RT @/.test(raw.text)) continue;
    const posted = Date.parse(raw.created || raw.created_at || "");
    const links = [...(raw.urls || []), ...(raw.links || []), ...(raw.text.match(/https:\/\/[^\s)]+/g) || [])];
    posts.push({
      id: String(raw.id),
      url: raw.url || `https://x.com/${handle}/status/${raw.id}`,
      text: raw.text,
      authorHandle: handle,
      authorName: raw.author_name || author?.name || handle,
      authorBio: raw.author_description || author?.description || "",
      authorWebsite: raw.author_website || author?.website || null,
      postedAt: Number.isFinite(posted) ? new Date(posted).toISOString() : new Date(0).toISOString(),
      links: [...new Set(links.filter((link) => /^https:\/\//.test(link) && !/^https:\/\/t\.co\//.test(link)))],
      isReply: Boolean(raw.is_reply),
      replies: countOf(raw.replies, raw.reply_count),
    });
  }
  return { posts, nextCursor: output?.next_cursor || null };
}

/** Either shape: getxapi's {tweets} or Treg routed {output: {posts}}. */
export function parseXSearch(payload: unknown) {
  const value = payload as { tweets?: unknown };
  return Array.isArray(value?.tweets) ? parseGetXApiSearch(payload) : parseRoutedXSearch(payload);
}

const HIRING_HINT = /\b(hiring|we'?re looking for|join (us|our team)|open roles?|founding (engineer|designer|pm|ae)|first (engineer|hire)|apply|careers|jobs?\b|dm me)/i;
const RAISE_HINT = /\b(raised|raising|funding|pre-?seed|seed|series [a-f]|led by|backed by)\b/i;
const ATS_LINK = /(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|recruitee\.com|personio\.|smartrecruiters\.com|ycombinator\.com\/companies\/[^/]+\/jobs|wellfound\.com|\/careers|\/jobs)/i;

/** Free first pass. Returns a class for clear cases and null for "ask the LLM". */
export function classifyByRules(post: XPost): XPostClass | null {
  if (post.isReply) return { id: post.id, kind: "other", roles: [], companyName: null, confidence: 90, classifier: "rules" };
  const hiring = HIRING_HINT.test(post.text) || post.links.some((link) => ATS_LINK.test(link));
  // No amount needed: "We raised our Series A, led by a16z" names none.
  const raise = RAISE_HINT.test(post.text);
  if (!hiring && !raise) return { id: post.id, kind: "other", roles: [], companyName: null, confidence: 80, classifier: "rules" };
  if (post.links.some((link) => ATS_LINK.test(link)) && /\bhiring\b/i.test(post.text)) {
    return { id: post.id, kind: "hiring", roles: [], companyName: null, confidence: 75, classifier: "rules" };
  }
  return null;
}

export function jobLinks(post: XPost) {
  return post.links.filter((link) => ATS_LINK.test(link));
}

function validateClasses(ids: Set<string>) {
  return (value: unknown): XPostClass[] | null => {
    const items = (value as { posts?: unknown })?.posts;
    if (!Array.isArray(items)) return null;
    const out: XPostClass[] = [];
    for (const item of items as Array<Record<string, unknown>>) {
      const id = String(item.id || "");
      if (!ids.has(id)) continue;
      const kind = item.kind === "hiring" || item.kind === "raise" ? item.kind : "other";
      out.push({
        id,
        kind,
        roles: Array.isArray(item.roles) ? item.roles.map(String).slice(0, 6) : [],
        companyName: typeof item.company === "string" && item.company.trim() ? item.company.trim() : null,
        confidence: confidence100(item.confidence),
        classifier: "llm",
        country: typeof item.country === "string" && /^[A-Za-z]{2}$/.test(item.country) ? item.country.toUpperCase() : null,
        lead: kind === "hiring" ? (item.lead === "strong" ? "strong" : "weak") : null,
        leadReason: kind === "hiring" && typeof item.lead_reason === "string" ? item.lead_reason.slice(0, 100) : null,
      });
    }
    return out;
  };
}

const X_CLASSIFY_SYSTEM = "You label X posts for a startup hiring tracker. kind=hiring only when the author's own company (a startup or tech company) is hiring now, not recruiters, staffing agencies, job boards, VC programmes or people seeking work; kind=raise only when the post announces the company's own new equity funding round (not valuation brags, revenue milestones or fund launches); otherwise other. roles = job titles named. company = the hiring or raising company's bare name. country = ISO 3166 alpha-2 of the company HQ or the role location if stated or clearly implied (e.g. APAC role, London startup), else null. For kind=hiring also rate lead: strong only when the hiring company is named, the author is that company or its founder/employee, and a concrete role or jobs link is given; weak when the company is unnamed, the author is an operator, recruiter or agency posting roles for other or several companies, or it is a vague 'we are hiring, DM me'. lead_reason = a few words. confidence 0-100.";

/** At max reasoning, 20 posts in one call left no tokens for the answer (25 Dec 2026). */
export const X_CLASSIFY_BATCH = 8;

/**
 * Classify posts: rules first, LLM for the ambiguous rest in small batches.
 * Without an LLM the ambiguous posts are kept as low-confidence "other".
 */
export async function classifyPosts(posts: XPost[], deps: LlmDeps, options: { allToLlm?: boolean; recallSample?: number } = {}) {
  const results = new Map<string, XPostClass>();
  const ambiguous: XPost[] = [];
  let fallbacks = 0;
  const ruleGuess = new Map<string, XPostClass>();
  for (const post of posts) {
    const ruled = classifyByRules(post);
    // Rules only settle clear non-signals. Anything that looks like hiring
    // goes to the LLM, which can tell a recruiter from the employer itself.
    if (ruled && ruled.kind === "other" && !(options.allToLlm && !post.isReply)) results.set(post.id, ruled);
    else {
      if (ruled) ruleGuess.set(post.id, ruled);
      ambiguous.push(post);
    }
  }
  const askLlm = (batch: XPost[]) => completeJson({
    task: "x_classify_v3",
    system: X_CLASSIFY_SYSTEM,
    user: JSON.stringify({
      schema: '{"posts":[{"id":"","kind":"hiring|raise|other","roles":[""],"company":"","country":"US|null","lead":"strong|weak|null","lead_reason":"","confidence":0}]}',
      posts: batch.map((post) => ({ id: post.id, author: `${post.authorName} (@${post.authorHandle}) ${post.authorBio}`.slice(0, 200), text: post.text.slice(0, 600) })),
    }),
    maxTokens: 1200,
    effort: "low",
    validate: validateClasses(new Set(batch.map((post) => post.id))),
  }, deps);
  for (let index = 0; index < ambiguous.length; index += X_CLASSIFY_BATCH) {
    const batch = ambiguous.slice(index, index + X_CLASSIFY_BATCH);
    const result = await askLlm(batch);
    for (const item of result.value || []) results.set(item.id, item);
    const failed = result.source === "fallback";
    fallbacks += failed ? 1 : 0;
    for (const post of batch) {
      if (!results.has(post.id)) {
        // A post the model answered for but skipped is not a signal; only a
        // failed batch falls back to the rules guess, at low confidence.
        const guess = failed ? ruleGuess.get(post.id) : undefined;
        results.set(post.id, guess ? { ...guess, confidence: Math.min(guess.confidence, 40) } : { id: post.id, kind: "other", roles: [], companyName: null, confidence: 30, classifier: "rules" });
      }
    }
  }
  // Recall check: the rules settle most posts as "other" without the LLM. Ask
  // the LLM about a sample of them; any it calls a signal is a rules blind spot
  // (and is kept).
  const rulesMissed: string[] = [];
  let recallChecked = 0;
  if (options.recallSample && deps.config) {
    const settled = posts.filter((post) => !post.isReply && results.get(post.id)?.classifier === "rules" && results.get(post.id)?.kind === "other");
    const pick = settled.filter((_, index) => index % Math.max(1, Math.floor(settled.length / options.recallSample!)) === 0).slice(0, options.recallSample);
    for (let index = 0; index < pick.length; index += X_CLASSIFY_BATCH) {
      const batch = pick.slice(index, index + X_CLASSIFY_BATCH);
      const check = await askLlm(batch);
      if (check.source !== "fallback") recallChecked += batch.length;
      for (const item of check.value || []) {
        if (item.kind === "other") continue;
        results.set(item.id, item);
        // This goes in a public log: the id finds the post, and names nobody.
        rulesMissed.push(`post ${item.id} (${item.kind})`);
      }
    }
  }
  return Object.assign(results, { llmFallbackBatches: fallbacks, rulesMissed, recallChecked });
}

export function raiseFromPost(post: XPost, label: XPostClass): RaiseRecord | null {
  if (label.kind !== "raise") return null;
  // The name of the author is not the name of a company.
  const company = label.companyName;
  if (!company) return null;
  return {
    companyName: company,
    companyDomain: domainMatchesCompany(domainFromUrl(post.authorWebsite), label.companyName),
    roundType: roundTypeFromText(post.text),
    roundInferred: false,
    amountUsd: amountUsdFromText(post.text),
    announcedOn: post.postedAt.slice(0, 10),
    sourceKind: "x",
    sourceUrl: post.url,
    evidenceUrl: post.url,
    investors: [],
    industry: null,
    region: null,
    country: label.country === "US" || label.country === "CA" ? label.country : label.country ? "other" : null,
    confidence: Math.min(60, label.confidence),
  };
}

export function domainFromUrl(url: string | null | undefined) {
  if (!url) return null;
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return /\.(com|io|ai|co|dev|app|xyz|tech|so|sh|org|net|ca|us)$/.test(host) && !/^(x|twitter|linkedin|t|bit|linktr|lnkd)\./.test(host) ? host : null;
  } catch {
    return null;
  }
}
