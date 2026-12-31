/**
 * Scan for people who said they are hiring, on X and LinkedIn, every day.
 *
 * Usage: tsx scripts/radar/people.ts <command> [--dry-run]
 *   scan [--network=all] [--days=7] [--max-calls=<searches a network>]   read posts, then check job boards
 *                                       network: x | linkedin | all
 *                                       --reread (dry run only): also read posts that are stored already
 *   import-pool <file.csv>              columns: handle, name, bio
 *   import-statements <file.json>       reviewed statements (HiringStatement[])
 *   review <file.json>                  write the statements that wait for review
 *   decide <file.json>                  approve (ok: true) or refuse (ok: false) them
 *   hide <handle>                       take a person off the page, keep the records
 *   delete <handle>                     delete a person and their statements for good, and refuse them later
 *
 * No person reads the posts. checkBeforePublish (lib/people/scan.ts) decides, and
 * what passes goes on the site when PEOPLE_PUBLISH names its network. "review" and "decide" stay for statements
 * that an import held back.
 * For a person on LinkedIn, <handle> is "in/name".
 *
 * Searches use only Treg's free daily allowances. When it is used up the scan
 * stops; it never moves to a paid search. The LLM reads only posts that pass
 * the free rules, inside LLM_MONTHLY_BUDGET_USD and
 * PAID_MONTHLY_CAP_USD.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, TREG_TOKEN, LLM_* (see lib/radar/llm.ts), RADAR_CACHE_DIR
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkBoard, findCompanySite, nameKey, wrongCompany } from "../../lib/people/board";
import { followQueries, hasNextPage, LINKEDIN_QUERIES, LINKEDIN_SEARCH, linkedInSearchError, mayBeHiringOnLinkedIn, parseLinkedInSearch, type LinkedInPost, type LinkedInQuery } from "../../lib/people/linkedin";
import { checkBeforePublish, isOpenAnywhere, labelStatements, limitUnposted, mayBeHiring, onlyWayIsPerson, openXQueries, poolQueries, saysUsOrCanada, toStatement, whyLeftOut } from "../../lib/people/scan";
import { daysSinceScan, isSlowDay, quietDays } from "../../lib/people/season";
import { validateStatement, type HiringStatement, type PoolPerson } from "../../lib/people/store";
import { NOT_READ_CHROME_ARGS, withoutNotReadHosts } from "../../lib/not-read-hosts";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import { PlaywrightDriver, RobotsGuardedDriver } from "../../lib/radar/free-check/driver";
import { parseTinyfishSearch } from "../../lib/radar/news-search";
import { aiMoneyUsed, llmConfigFromEnv, memoryLlmCache, type LlmDeps } from "../../lib/radar/llm";
import { summarizeSpend } from "../../lib/radar/spend";
import { tregCall, TregBudgetExceeded, tregConfigFromEnv, TregCallError, waitForFreeCalls } from "../../lib/radar/treg";
import { parseXSearch, type XPost } from "../../lib/radar/x-signals";
import { openRunLedger } from "./ledger";
import { readCareers } from "./read-careers";

const env = process.env;
const args = process.argv.slice(2);
const [command = "", target = ""] = args.filter((arg) => !arg.startsWith("--"));
const option = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
const flag = (name: string) => Number(option(name)) || 0;
const dryRun = args.includes("--dry-run");
const now = new Date();
const runKey = `people:${now.toISOString().replace(/[:.]/g, "-")}`;
type Stored = { pool: PoolPerson[]; statements: HiringStatement[]; held: HiringStatement[] };
/** A network with no new statement for this many days is broken, even when every search works. Holidays, slow seasons and weekends do not count. */
const SILENT_DAYS: Record<Network, number> = { linkedin: 3, x: 5 };
/** The pool is read in parts, one a day: the free searches that this saves find more on LinkedIn. */
const X_PARTS = 3;
/** "Busy" answers of the paid X search that one scan waits for, 20 seconds each: 30 minutes. */
const MAX_BUSY = 90;
const FREE_SEARCH = "treg.x.search.posts:free";
/** $0.00033 a search. Only with PEOPLE_X_SEARCH=paid, which needs the owner's yes. It gives more posts than the free search, and each author's bio. */
const PAID_SEARCH = "getxapi.x.search.posts";

function required(name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function api<T>(pathname: string, body?: unknown): Promise<T> {
  const response = await fetch(`${required("OH_SHI_BASE_URL").replace(/\/+$/, "")}${pathname}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${required("OH_SHI_INGEST_TOKEN")}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${pathname} -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json() as Promise<T>;
}

/** The websites of the companies on our list, by name, and the LinkedIn pages that we know. */
async function ownCompanies() {
  const pages: string[] = [];
  const names = new Map<string, string[]>();
  for (let offset: number | null = 0; offset !== null;) {
    const page: { rows: Array<{ name: string; domain: string | null; linkedinUrl?: string | null }>; next_offset: number | null } = await api(`/api/internal/radar/context?part=companies&offset=${offset}`);
    for (const row of page.rows) if (row.linkedinUrl) pages.push(row.linkedinUrl);
    for (const row of page.rows) if (row.domain) names.set(nameKey(row.name), [...(names.get(nameKey(row.name)) || []), row.domain]);
    offset = page.next_offset;
  }
  return { names, pages };
}

async function store(kind: "pool" | "statements", records: unknown[], hold = false) {
  if (dryRun) {
    // GitHub keeps job logs, out of reach of the delete command, so names stay out of them.
    console.log(`[dry-run] would write ${records.length} ${kind}${env.GITHUB_ACTIONS ? "" : `:\n${JSON.stringify(records.slice(0, 5), null, 1)}`}`);
    return;
  }
  for (let index = 0; index < records.length; index += 200) await api("/api/internal/people", { kind, hold, records: records.slice(index, index + 200) });
}

/** Minimal CSV reader: quoted fields, doubled quotes, newlines inside quotes. */
function parseCsv(source: string) {
  const rows: string[][] = [[""]];
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    const row = rows[rows.length - 1];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { row[row.length - 1] += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else row[row.length - 1] += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") row.push("");
    else if (char === "\n") rows.push([""]);
    else if (char !== "\r") row[row.length - 1] += char;
  }
  const [header, ...body] = rows.filter((row) => row.length > 1);
  return body.map((row) => Object.fromEntries(header.map((name, index) => [name.trim(), row[index] || ""])));
}

type Network = "x" | "linkedin";
/** LinkedIn first: it needs fewer searches and finds more posts. */
const NETWORKS: Network[] = ["linkedin", "x"];
/** About 90 searches need three hours of free calls. The job stops at 330 minutes. */
const SEARCH_DEADLINE = now.getTime() + 285 * 60_000;
const listOf = (value: string | undefined) => NETWORKS.filter((network) => (value || "").toLowerCase().split(/[\s,]+/).includes(network));

const networksToRead = (value: string | undefined): Network[] => (!value || value === "all" ? NETWORKS : listOf(value));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Free web search (TinyFish, 30 a minute) for the website of a company. No key means no search. */
async function searchWeb(query: string) {
  if (!env.TINYFISH_API_KEY) return [];
  await sleep(2_100);
  const url = new URL("https://api.search.tinyfish.ai");
  url.search = new URLSearchParams({ query, language: "en", location: "US" }).toString();
  const response = await fetch(url, { headers: { "X-API-Key": env.TINYFISH_API_KEY, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  return response.ok ? parseTinyfishSearch(await response.json(), new Date()) : [];
}

function byDay(posts: XPost[]) {
  const days: Record<string, number> = {};
  for (const day of posts.map((post) => post.postedAt.slice(0, 10)).sort()) days[day] = (days[day] || 0) + 1;
  return days;
}

type SearchPlan<P> = { endpoint: string; queries: Array<Record<string, string>>; parse: (data: unknown) => P[]; fullPage: number; paid?: boolean; method?: "GET" | "POST";
  /** The reason why an answer with status 200 is still a failure. */
  failed?: (data: unknown) => string | null;
  /** The search for the next page, or null at the end. */
  next?: (data: unknown, query: Record<string, string>) => Record<string, string> | null;
};

/** Runs searches one by one. For free ones it waits for the next hour of free calls, and stops when the day's are used up. */
async function searchAll<P extends XPost>(plan: SearchPlan<P>, deps: Parameters<typeof tregCall>[2]) {
  const posts = new Map<string, P>();
  const queries = [...plan.queries];
  const again = new Set<Record<string, string>>();
  let calls = 0, full = 0, failures = 0, busy = 0, stopped: string | null = null;
  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index];
    try {
      calls += 1;
      if (plan.paid) await sleep(3_000);
      const { data } = await tregCall(plan.endpoint, plan.paid || plan.method === "GET" ? { method: "GET", query } : { method: "POST", body: query }, deps);
      const failure = plan.failed?.(data);
      if (failure) throw new Error(failure);
      const found = plan.parse(data);
      const next = plan.next?.(data, query);
      if (next) queries.splice(index + 1, 0, next);
      if (found.length >= plan.fullPage) full += 1;
      for (const post of found) posts.set(post.id, post);
      failures = 0;
    } catch (error) {
      if (error instanceof TregBudgetExceeded) { stopped = "money limit reached"; break; }
      // The paid search has one limit a minute for all its customers. A refused search costs nothing.
      if (plan.paid && error instanceof TregCallError && error.status === 429 && busy < MAX_BUSY) {
        busy += 1; calls -= 1; index -= 1;
        await sleep(20_000);
        continue;
      }
      if (await waitForFreeCalls(error, SEARCH_DEADLINE, sleep)) { calls -= 1; index -= 1; continue; }
      failures += 1;
      console.warn(`search failed: ${(error as Error).message}`);
      if (!plan.paid && error instanceof TregCallError && error.tregRefusal && [402, 429].includes(error.status)) { stopped = "free allowance used up"; break; }
      // A provider that is down for a minute must not end the day's scan.
      await sleep(Math.min(60_000, 5_000 * 2 ** failures));
      if (failures >= 5) { stopped = "5 searches failed in a row"; break; }
      if (!again.has(query)) { again.add(query); index -= 1; }
    }
  }
  return { posts: [...posts.values()], report: { ...(plan.paid && { busy_answers: busy }), searches: calls, planned: queries.length, stopped, full_pages: full, posts: posts.size } };
}

/** The newest posts first, page by page, back to the last complete scan and at most one week. */
function searchLinkedIn(treg: Parameters<typeof tregCall>[2], since: string, plan: LinkedInQuery[]) {
  const limit = flag("max-calls");
  const pagesLeft = new Map<Record<string, string>, number>();
  const queries = plan.slice(0, limit || plan.length).map(({ pages, ...words }) => {
    const query = { ...words, postedLimit: "week", sortBy: "date", page: "1" };
    // After days off there are more new posts. LinkedIn gives 5 pages at most.
    pagesLeft.set(query, limit ? 1 : pages > 1 && daysSinceScan(now) > 1 ? 5 : pages);
    return query;
  });
  return searchAll({
    endpoint: LINKEDIN_SEARCH, method: "GET", parse: parseLinkedInSearch, fullPage: 50, failed: linkedInSearchError, queries,
    next: (data, query) => {
      const left = (pagesLeft.get(query) || 1) - 1, page = Number(query.page);
      if (left < 1 || !hasNextPage(data, page, since)) return null;
      const next = { ...query, page: String(page + 1) };
      pagesLeft.set(next, left);
      return next;
    },
  }, treg);
}

async function scan() {
  const networks = networksToRead(option("network"));
  if (!networks.length) throw new Error("--network must be x, linkedin or all");
  const tregConfig = tregConfigFromEnv(env);
  if (!tregConfig) throw new Error("TREG_TOKEN is required");
  const cacheFile = path.join(env.RADAR_CACHE_DIR || ".radar-cache", "people-seen.json");
  let seen: string[] = [];
  try { seen = JSON.parse(await readFile(cacheFile, "utf8")); } catch { /* first run */ }
  const known = new Set(seen);
  // The time of the last complete LinkedIn scan. With none, three days back or more after days off.
  const lastScanFile = path.join(path.dirname(cacheFile), "people-linkedin-until.txt");
  const daysOff = daysSinceScan(now);
  const fewDaysAgo = new Date(now.getTime() - Math.max(3, daysOff) * 86_400_000).toISOString();
  const since = await readFile(lastScanFile, "utf8").then((text) => (Number.isFinite(Date.parse(text)) ? text.trim() : fewDaysAgo), () => fewDaysAgo);
  let linkedInRead = false;
  const { pool, statements, held } = await api<Stored>("/api/internal/people");
  const stored = [...statements, ...held];
  for (const statement of stored) known.add(statement.id);
  if (dryRun && args.includes("--reread")) known.clear();
  // A hidden post with no poster was read before the contact rule. It is read again, so that only the rule can bring it out.
  for (const statement of held) if (!statement.poster) known.delete(statement.id);
  const people = new Map(pool.map((person) => [person.handle.toLowerCase(), person]));

  // Opens with this month's spend. If that is unknown, the ledger stops all paid calls.
  const ledger = await openRunLedger({ runKey, env });
  const byTask: Record<string, { calls: number; usd: number }> = {};
  const llm: LlmDeps = {
    config: llmConfigFromEnv(env), cache: memoryLlmCache(), ledger, onError: (reason) => console.warn(`llm: ${reason.slice(0, 160)}`),
    onUsage: ({ task, costUsd }) => { const row = byTask[task] ||= { calls: 0, usd: 0 }; row.calls += 1; row.usd += costUsd; },
  };
  if (!llm.config) throw new Error("LLM_API_KEY is required: rules alone cannot tell a hiring statement from a joke");
  // Posts that wait for an answer after a scan that did read some: a pause with a warning. The next scan with money reads the last week again.
  const pause = async (what: string) => {
    if (!await aiMoneyUsed(llm.config!, ledger)) return false;
    console.log(`::warning title=AI money used up::The AI money that this run may use this month ($${llm.config!.monthlyBudgetUsd.toFixed(2)}) is used up. ${what}`);
    return true;
  };
  const treg = { config: tregConfig, ledger };
  if (await pause(dryRun ? "This test read no posts, so the AI is not tried on real posts." : "Nothing was searched. The scan reads posts again on the 1st of next month (UTC).")) {
    // The searches are free, so a test still shows that they work.
    if (dryRun && networks.includes("linkedin")) {
      const { posts, report } = await searchLinkedIn(treg, since, LINKEDIN_QUERIES);
      console.log(JSON.stringify({ linkedin: { ...report, for_the_ai: posts.filter(mayBeHiringOnLinkedIn).length } }, null, 2));
      if (!posts.length) process.exitCode = 1;
    }
    // A daily scan that searched nothing is red (30 Dec 2026: such a scan was green, and the site got no new post that day
    // with no sign of it). A red run is started again by the clock, so a limit that goes up the same day still gives a scan.
    if (!dryRun) {
      console.error("::error title=No scan::This scan searched nothing, because the AI money of this month is used up. The site gets no new hiring posts until there is money again.");
      process.exitCode = 1;
    }
    return;
  }
  const reader = withoutNotReadHosts();
  const fetcher = pacedFetcher(reader, { timeoutMs: 15_000 });
  const browser = new RobotsGuardedDriver(new PlaywrightDriver({ channel: env.HEADLESS_CHANNEL || "chrome", executablePath: env.HEADLESS_EXECUTABLE || undefined, args: NOT_READ_CHROME_ARGS }), { fetcher: reader });
  const { names: companies, pages: companyPages } = await ownCompanies().catch((error) => { console.warn(`own companies not read: ${(error as Error).message}`); return { names: new Map<string, string[]>(), pages: [] as string[] }; });
  const boardDeps = { fetcher, llm, now, companies, search: searchWeb, readCareers: (url: string) => readCareers(url, browser) };
  const read: string[] = [];
  const report: Record<string, unknown> = {};

  for (const network of networks) {
    let result: { posts: XPost[]; report: Record<string, unknown> };
    if (network === "x") {
      // A week back, so that a missed turn or a week with no scan loses no post. Posts that we already read cost nothing.
      const days = flag("days") || 7;
      const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
      const handles = [...people.keys()].filter((handle) => !handle.startsWith("in/"));
      const all = poolQueries(handles, since);
      const part = Math.floor(now.getTime() / 86_400_000) % X_PARTS;
      const ofPool = all.filter((_, index) => index % X_PARTS === part);
      const open = openXQueries(new Date(now.getTime() - (daysOff + 1) * 86_400_000).toISOString().slice(0, 10));
      const limit = flag("max-calls");
      const paid = env.PEOPLE_X_SEARCH === "paid";
      const queries = (limit ? [...ofPool.slice(0, Math.floor(limit / 2)), ...open.slice(0, Math.ceil(limit / 2))] : [...ofPool, ...open]).map((q) => ({ q, ...(paid && { product: "Latest" }) }) as Record<string, string>);
      result = await searchAll({ endpoint: paid ? PAID_SEARCH : FREE_SEARCH, queries, parse: (data) => parseXSearch(data).posts, fullPage: 20, paid }, treg);
      result.posts = result.posts.map((post) => ({ ...post, authorBio: post.authorBio || people.get(post.authorHandle.toLowerCase())?.bio || "" }));
    } else {
      const follow = followQueries([...people.keys()], companyPages, Math.floor(now.getTime() / 86_400_000));
      result = await searchLinkedIn(treg, since, [...LINKEDIN_QUERIES, ...follow]);
      result.report.follow_searches = follow.length;
    }
    const fresh = result.posts.filter((post) => !known.has(post.id));
    const maybe = fresh.filter(network === "x" ? mayBeHiring : mayBeHiringOnLinkedIn).slice(0, flag("max-posts") || undefined);
    const { labels, failed } = await labelStatements(maybe, llm, network);
    const labelled = maybe.filter((post) => labels.has(post.id));
    const { checks, failed: unchecked } = await checkBeforePublish(labelled.map((post) => ({ post, label: labels.get(post.id)! })), llm);
    const retry = new Set([...failed, ...unchecked]);
    if (network === "linkedin") linkedInRead = !result.report.stopped && !retry.size;
    read.push(...fresh.map((post) => post.id).filter((id) => !retry.has(id)));
    const found: HiringStatement[] = [];
    const leftOut = new Map<string, string>();
    const postsBy = new Map<string, number>();
    for (const post of result.posts.filter(network === "x" ? mayBeHiring : mayBeHiringOnLinkedIn)) postsBy.set(post.authorHandle, (postsBy.get(post.authorHandle) || 0) + 1);
    for (const post of labelled.filter((item) => checks.get(item.id)?.publish)) {
      const check = checks.get(post.id)!;
      const label = labels.get(post.id)!;
      const statement = { ...toStatement(post, label, people.get(post.authorHandle.toLowerCase())), contact: check.asks || label.contact, poster: check.poster, replies: post.replies ?? null };
      const text = network === "x" ? post.text : post.links.join(" ");
      const evidence = { bio: post.authorBio, text, post: post.text };
      const site = await findCompanySite(statement, evidence, boardDeps);
      const wrong = wrongCompany(site, saysUsOrCanada(post, label.country), isOpenAnywhere(post));
      if (wrong) {
        leftOut.set(post.id, wrong);
        if (dryRun) console.log(`[dry-run] ${network} ${post.id} ${wrong}: ${site.domain || "no site"}, site says ${site.facts?.country || "no country"}`);
        continue;
      }
      const checked = await checkBoard(statement, evidence, boardDeps, site);
      const limited = network === "x" ? checked : limitUnposted(checked, post as LinkedInPost);
      found.push(limited);
      const why = whyLeftOut(limited, check, { postsThisWeek: postsBy.get(post.authorHandle) || 0, onlyWayIsPerson: onlyWayIsPerson(post, statement.contact) });
      if (why) leftOut.set(post.id, why);
    }
    // Post ids and reasons only: names and words of a post stay out of the public log.
    if (dryRun) for (const post of maybe) console.log(`[dry-run] ${network} ${post.id} ${!labels.has(post.id) ? (retry.has(post.id) ? "no answer" : "not hiring") : checks.get(post.id)?.reason || "no answer"}`);
    const worth = found.filter((item) => !leftOut.has(item.id));
    const reasons: Record<string, number> = {};
    for (const reason of [...labelled.filter((post) => checks.get(post.id)?.publish === false).map((post) => checks.get(post.id)!.reason), ...leftOut.values()]) reasons[reason] = (reasons[reason] || 0) + 1;
    if (dryRun) for (const item of found) console.log(`[dry-run] ${network} ${item.id} ${leftOut.get(item.id) || "shown"}: ${item.poster}, contact ${item.contact || "none"}, ${item.replies ?? "?"} replies, ${item.roles.length} roles named, board: ${item.boardStatus}, ${item.companyDomain || "no site"}, ${item.boardRoleCount ?? "no"} roles read`);
    const valid = worth.map(validateStatement).filter((item): item is HiringStatement => typeof item !== "string");
    const publish = listOf(env.PEOPLE_PUBLISH).includes(network);
    await store("statements", valid, !publish);
    // A person whose post passed every check hires again: the next scans follow this person, also when the company is not on our list.
    const passed = new Set(valid.map((item) => item.id));
    const newPeople = labelled.filter((post) => passed.has(post.id) && !people.has(post.authorHandle.toLowerCase()));
    await store("pool", newPeople.map((post) => ({ handle: post.authorHandle, name: post.authorName, bio: post.authorBio })));
    // Posts that passed the check while publishing was off come out now.
    const waiting = held.filter((item) => item.personHandle.startsWith("in/") === (network === "linkedin") && (item.poster || passed.has(item.id))).map((item) => item.id);
    if (publish && waiting.length && !dryRun) await api("/api/internal/people", { kind: "review", approve: waiting, reject: [] });
    report[network] = {
      ...result.report, slow_day: isSlowDay(now), new_people: newPeople.length, new_posts: fresh.length, read_by_llm: maybe.length, llm_failed: retry.size, proposed: labelled.length, refused: labelled.filter((post) => checks.get(post.id)?.publish === false).length, published: publish ? valid.length : 0, hidden: publish ? 0 : valid.length,
      // Counts by day show a holiday dip and a weak search apart.
      posts_by_day: byDay(result.posts), hiring_by_day: byDay(labelled),
      left_out: reasons, not_listed: valid.filter((item) => item.boardStatus === "unposted").length, also_listed: valid.filter((item) => item.boardStatus === "posted").length, not_checked: valid.filter((item) => item.boardStatus === "unknown").length,
    };
    // Posts with no answer wait: the next scan reads them again. With many of them the run is red, so the clock starts it again the same day.
    const noAnswer = retry.size > Math.max(10, maybe.length / 5) || (maybe.length && failed.length === maybe.length) || (labelled.length && unchecked.length === labelled.length);
    const paused = retry.size > 0 && await pause(`${retry.size} posts of ${network} wait for an answer.`);
    if (!result.posts.length || (noAnswer && !paused)) process.exitCode = 1;
    const newest = [...stored, ...valid].filter((item) => item.personHandle.startsWith("in/") === (network === "linkedin")).map((item) => item.postedAt).sort().pop();
    // A pull request's test makes a few searches and stores nothing, so its newest post says nothing about the daily scan.
    if (!flag("max-calls") && (!newest || quietDays(new Date(newest), now) > SILENT_DAYS[network])) {
      console.error(`::error::${network}: the newest hiring post is from ${newest || "never"}, more than ${SILENT_DAYS[network]} days ago (holidays and weekends not counted).`);
      process.exitCode = 1;
    }
  }

  // Earlier statements again: a role can reach the board days after the post.
  const again: HiringStatement[] = [];
  for (const statement of stored.filter((item) => item.boardStatus !== "posted")) {
    const checked = await checkBoard(statement, { bio: people.get(statement.personHandle)?.bio || "", text: "" }, boardDeps);
    if (dryRun) console.log(`[dry-run] again ${statement.id} board: ${statement.boardStatus} -> ${checked.boardStatus}, ${checked.companyDomain || "no site"}, ${checked.boardUrl || "no board"}`);
    // The links of the LinkedIn post are not stored, so a later check can only find the role, not deny it.
    again.push(statement.personHandle.startsWith("in/") ? limitUnposted(checked, null) : checked);
  }
  await store("statements", again.map(validateStatement).filter((item): item is HiringStatement => typeof item !== "string"));

  await Promise.race([browser.close?.(), sleep(10_000)]);
  const spend = summarizeSpend(ledger.entries);
  // Paid use counts against the monthly caps in a dry run too.
  await ledger.save();
  if (!dryRun) {
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify([...new Set([...seen, ...read])].slice(-20_000)));
    if (linkedInRead) await writeFile(lastScanFile, now.toISOString());
  }
  Object.assign(report, { people: people.size, checked_again: again.length, llm_usd: spend.reduce((sum, item) => sum + item.usd, 0), llm_by_task: byTask });
  console.log(JSON.stringify(report, null, 2));
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `## People hiring\n\n\`\`\`json\n${JSON.stringify(report, null, 2)}\n\`\`\`\n`);
}

/** Writes the held statements to a file with ok=null. Set ok to true or false, then run "decide". */
async function review(file: string) {
  // Job files of a public repository are public.
  if (env.GITHUB_ACTIONS) throw new Error("review writes names, so it must not run on GitHub");
  const { held } = await api<Stored>("/api/internal/people");
  await writeFile(file, JSON.stringify(held.map((item) => ({ ok: null, ...item })), null, 1));
  console.log(`${held.length} statements wait for review`);
}

async function decide(file: string) {
  const rows = JSON.parse(await readFile(file, "utf8")) as Array<{ id: string; ok: boolean | null }>;
  const ids = (ok: boolean) => rows.filter((row) => row.ok === ok).map((row) => row.id);
  console.log(JSON.stringify(await api("/api/internal/people", { kind: "review", approve: ids(true), reject: ids(false) })));
}

async function main() {
  if (command === "scan") return scan();
  if (command === "import-pool") return store("pool", parseCsv(await readFile(target, "utf8")).map(({ handle, name, bio }) => ({ handle, name, bio })));
  if (command === "import-statements") return store("statements", JSON.parse(await readFile(target, "utf8")));
  if (command === "review" && target) return review(target);
  if (command === "decide" && target) return decide(target);
  if (command === "hide" && target) return void await api("/api/internal/people", { kind: "hide", handle: target });
  if (command === "delete" && target) return void console.log(JSON.stringify(await api("/api/internal/people", { kind: "delete", handle: target })));
  throw new Error("Usage: people.ts scan | import-pool <csv> | import-statements <json> | review <json> | decide <json> | hide <handle> | delete <handle>");
}

main().then(() => process.exit(), (error) => { console.error(error); process.exit(1); });
