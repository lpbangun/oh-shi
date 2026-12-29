/**
 * Latest raise and funding stage for each tracked company.
 *
 * Free web search (TinyFish) plus the raises table give the evidence, the LLM
 * reads it, and rules decide. A round counts only when the cited result names
 * the company and states that round, so a model guess never reaches the site.
 * A Form D filing gives an amount and a date but never a stage: the round we
 * estimate from its amount is often wrong for later-stage companies.
 */
import { isPublicSource } from "../people/links";
import { completeJson, type LlmDeps } from "./llm";
import { amountUsdFromText, normalizeCompanyName, roundTypeFromText, type RaiseRecord } from "./raises";

export type StageCompany = {
  id: string; name: string; domain: string; description: string; industry: string;
  stage: string; latestFundingDate: string | null;
};
export type StageRaise = {
  companyName: string; companyDomain: string | null; roundType: string; roundInferred: boolean | number;
  amountUsd: number | null; announcedOn: string; sourceUrl: string; sourceKind: string; evidenceJson?: string;
};
export type StageEvidence = { title: string; url: string; date: string | null; text: string };
export type CompanyFundingRecord = {
  companyId: string; stage: string | null; label: string; announcedOn: string | null; amountUsd: number | null; sourceUrl: string; title: string;
};
export type StageOutcome = {
  record: CompanyFundingRecord | null;
  /** Why nothing was found, or what was dropped on the way. */
  notes: string[];
};
type Round = { round: string | null; amountUsd: number | null; date: string | null; source: number };
type Reading = { matching: number[]; rounds: Round[]; accelerator: { name: string; batch: string | null; source: number } | null; status: string };

export const NO_STAGE = new Set(["", "not published", "unknown"]);
const ROUND_ORDER = ["Pre-seed", "Seed", "Series A", "Series B", "Series C", "Series D", "Series E", "Series F", "Series G", "Series H", "Series I", "Series J", "Series K", "Growth"];
const YC = /y\s*combinator|\byc\b|ycombinator/i;
const YC_CHEQUES = new Set([120_000, 125_000, 150_000, 500_000]);
const DATE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

export function stageQueries(company: Pick<StageCompany, "name" | "domain">) {
  return [
    `${company.name} ${company.domain} raises funding round`,
    `${company.name} (${company.domain}) latest funding Series seed investors`,
    `"${company.name}" startup raises million Series seed led by`,
  ];
}

const roundKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");

/** "series b extension", "Series B1", "pre seed" -> our stage names; anything else is null. */
export function stageName(value: string | null | undefined): string | null {
  const text = String(value || "").trim();
  const series = text.match(/\bseries[\s-]*([a-k])(?:\b|[\s-]?\d)/i)?.[1];
  if (series) return `Series ${series.toUpperCase()}`;
  if (/\bpre[\s-]?seed\b/i.test(text)) return "Pre-seed";
  if (/\bseed\b/i.test(text)) return "Seed";
  if (/\bgrowth\b/i.test(text)) return "Growth";
  return null;
}

/** Does this text state the round itself (not only an amount)? */
export function textStatesRound(text: string, stage: string) {
  if (stage === "Pre-seed") return /\bpre[\s-]?seed\b/i.test(text);
  if (stage === "Seed") return /\bseed\b/i.test(text.replace(/\bpre[\s-]?seed\b/gi, " "));
  if (stage === "Growth") return /\bgrowth\b/i.test(text);
  return new RegExp(`\\bseries[\\s-]*${stage.slice(-1)}(?:\\b|[\\s-]?\\d)`, "i").test(text);
}

export function textNamesCompany(text: string, company: Pick<StageCompany, "name" | "domain">) {
  const words = (value: string) => ` ${value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const haystack = words(text);
  const bare = company.name.replace(/\(.*?\)/g, " ");
  return text.toLowerCase().includes(company.domain.toLowerCase()) || haystack.includes(words(bare))
    || (roundKey(bare).length >= 6 && roundKey(text).includes(roundKey(bare)));
}

/** Amounts in the text, in dollars; used to check the amount the model reports. */
export function textStatesAmount(text: string, amountUsd: number) {
  for (const match of text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|mm|mn|million|b|bn|billion)?\b/gi)) {
    const unit = (match[2] || "").toLowerCase();
    const value = Number(match[1].replace(/,/g, "")) * (/^(k|thousand)$/.test(unit) ? 1e3 : /^b/.test(unit) ? 1e9 : /^m/.test(unit) ? 1e6 : 1);
    if (value > 0 && Math.abs(value - amountUsd) / amountUsd < 0.03) return true;
  }
  return false;
}

export function moneyLabel(amountUsd: number) {
  return amountUsd >= 1e9 ? `$${+(amountUsd / 1e9).toFixed(2)}B` : amountUsd >= 1e6 ? `$${+(amountUsd / 1e6).toFixed(1)}M` : `$${Math.round(amountUsd / 1e3)}K`;
}

/** Raises we already hold for this company. A name-only match is evidence to read, not a fact. */
export function raisesFor(company: StageCompany, raises: StageRaise[]) {
  const key = normalizeCompanyName(company.name);
  return raises.filter((raise) => raise.companyDomain ? raise.companyDomain === company.domain : Boolean(key) && normalizeCompanyName(raise.companyName) === key);
}

export type CompanyRaise = { companyName: string; companyDomain: string; title: string; announcedOn: string; sourceUrl: string };

/**
 * Funding news stored on a company that the raises table does not have. This job
 * and the news search write to different tables, so without this step a round can
 * show on the company page and be missing from the Raises page. A raise held by
 * name only gets the company's domain, but only when the amounts agree.
 */
export function raisesToAdd(found: CompanyRaise[], raises: StageRaise[]): RaiseRecord[] {
  const near = (raise: StageRaise, day: string) => Math.abs(Date.parse(raise.announcedOn) - Date.parse(day)) <= 45 * 86_400_000;
  const byDomain = new Set<string>();
  const added: RaiseRecord[] = [];
  for (const item of [...found].sort((a, b) => b.announcedOn.localeCompare(a.announcedOn))) {
    const name = item.companyName.replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
    const amountUsd = amountUsdFromText(item.title);
    const roundType = roundTypeFromText(item.title.replace(item.companyName, " "));
    if (!name || !/^https:\/\//.test(item.sourceUrl) || (!amountUsd && roundType === "unknown")) continue;
    if (byDomain.has(item.companyDomain) || raises.some((raise) => raise.companyDomain === item.companyDomain && near(raise, item.announcedOn))) continue;
    const sameName = raises.filter((raise) => !raise.companyDomain && near(raise, item.announcedOn) && normalizeCompanyName(raise.companyName) === normalizeCompanyName(name));
    if (sameName.some((raise) => !raise.amountUsd || !amountUsd || Math.abs(raise.amountUsd - amountUsd) / amountUsd > 0.1)) continue;
    byDomain.add(item.companyDomain);
    added.push({
      companyName: name, companyDomain: item.companyDomain, roundType, roundInferred: false, amountUsd, announcedOn: item.announcedOn,
      sourceKind: "news", sourceUrl: item.sourceUrl, evidenceUrl: item.sourceUrl, investors: [], industry: null, region: null, country: null, confidence: 70,
    });
  }
  return added;
}

export function raiseEvidence(raise: StageRaise): StageEvidence {
  const inferred = Boolean(raise.roundInferred) || raise.roundType === "unknown";
  const round = inferred ? "round not stated" : raise.roundType === "series_d_plus" ? "Series D or later (letter not stated)" : raise.roundType.replace("pre_seed", "pre-seed").replace(/_/g, " ");
  let url = raise.sourceUrl;
  try { url = (JSON.parse(raise.evidenceJson || "[]") as string[]).find((item) => /^https:/.test(item) && !/news\.google\.com/.test(item) && isPublicSource(item)) || url; } catch { /* keep sourceUrl */ }
  return {
    title: `${raise.companyName}${raise.companyDomain ? ` (${raise.companyDomain})` : ""}: ${raise.sourceKind === "form_d" ? "SEC Form D filing" : "funding story"}`,
    url, date: raise.announcedOn,
    text: `${raise.companyName} raised ${raise.amountUsd ? moneyLabel(raise.amountUsd) : "an undisclosed amount"}, ${round}, ${raise.announcedOn}.`,
  };
}

/** Companies to look up: no stage or date yet, or we hold a newer raise than the one shown. */
/**
 * Companies to look up, those with a raise newer than the stored one first, so that a
 * small daily limit (FUNDING_STAGE_MAX) still reaches new raises before old gaps.
 */
export function stageTargets(companies: StageCompany[], raises: StageRaise[], lookedUp: Record<string, string>, now: Date, retryDays = 30) {
  const hasNewRaise = (company: StageCompany) => {
    const newest = raisesFor(company, raises).map((raise) => raise.announcedOn).sort().pop();
    const last = lookedUp[company.id];
    return Boolean(newest && newest > (company.latestFundingDate || "") && (!last || newest > last));
  };
  const picked = companies.filter((company) => {
    const last = lookedUp[company.id];
    if (hasNewRaise(company)) return true;
    if (last && now.getTime() - Date.parse(last) < retryDays * 86_400_000) return false;
    // A round older than 9 months may no longer be the latest one.
    return NO_STAGE.has(company.stage.trim().toLowerCase()) || !company.latestFundingDate
      || now.getTime() - Date.parse(company.latestFundingDate) > 270 * 86_400_000;
  });
  const fresh = picked.filter(hasNewRaise);
  return [...fresh, ...picked.filter((company) => !fresh.includes(company))];
}

/** Discovery stores this text when it knows nothing about the company yet. */
export const PLACEHOLDER_PROFILE = /^Profile discovered from/i;

/** Title and meta description of a homepage: what the company does, in its own words. */
export function homepageProfile(html: string) {
  const clean = (value: string) => value.replace(/&amp;/g, "&").replace(/&#0?39;|&#x27;|&apos;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/&[a-z#0-9]+;/gi, " ").replace(/\s+/g, " ").trim();
  const parts = [html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ""];
  for (const [tag] of html.matchAll(/<meta\b[^>]+>/gi)) {
    if (/(?:name|property)\s*=\s*["'](?:og:|twitter:)?description["']/i.test(tag)) parts.push(tag.match(/content\s*=\s*"([^"]*)"/i)?.[1] || tag.match(/content\s*=\s*'([^']*)'/i)?.[1] || "");
  }
  return [...new Set(parts.map(clean).filter(Boolean))].join(". ").slice(0, 400);
}

/** TinyFish search reply to evidence rows. Dates come as ISO, "Oct 5, 2026" or "4 days ago". */
export function parseSearchResults(payload: unknown, now: Date): StageEvidence[] {
  const rows = (payload as { results?: unknown })?.results;
  if (!Array.isArray(rows)) return [];
  return (rows as Array<Record<string, unknown>>).flatMap((row) => {
    const url = String(row.url || row.link || "");
    const title = String(row.title || "").replace(/\s+/g, " ").trim();
    if (!/^https:\/\//.test(url) || !title) return [];
    const raw = String(row.date ?? row.published ?? "").trim();
    const ago = raw.match(/^(\d+)\s+(hour|day|week)s?\s+ago$/i);
    const at = ago ? now.getTime() - Number(ago[1]) * { hour: 3_600_000, day: 86_400_000, week: 604_800_000 }[ago[2].toLowerCase() as "day"] : Date.parse(raw);
    return [{ title, url, date: Number.isFinite(at) ? new Date(at).toISOString() : null, text: String(row.snippet || row.description || "").replace(/<[^<>]+>/g, " ").replace(/\s+/g, " ").trim() }];
  });
}

const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
const PRESS = /(?:^|\.)(?:techcrunch|businesswire|prnewswire|globenewswire|finsmes|betakit|alleywatch|geekwire|siliconangle|venturebeat|axios|bloomberg|reuters|forbes|fortune|cnbc|wsj|nytimes|theinformation|fiercehealthcare|fiercebiotech|mobihealthnews|spacenews|vcnewsdaily|vcaonline|crunchbase|law|bizjournals|yahoo|pulse2|citybiz|thesaasnews|hitconsultant|electrek|aviationweek|coindesk|sec)\.(?:com|net|gov|org)$/;

/** The company's own site or a news outlet; other pages (startup databases, posts) need a second source. */
export function trustedSource(url: string, company: Pick<StageCompany, "domain">) {
  const host = hostOf(url);
  // crunchbase.com profiles are a database; only its news site is press.
  if (host === "crunchbase.com") return false;
  return host === company.domain || host.endsWith(`.${company.domain}`) || PRESS.test(host);
}

/** The results most likely to state a round of this company, best first. */
export function rankEvidence(items: StageEvidence[], company: StageCompany, limit = 18) {
  const score = (item: StageEvidence) => {
    const text = `${item.title} ${item.text}`;
    return (`${text} ${item.url}`.toLowerCase().includes(company.domain) ? 3 : 0) + (textNamesCompany(text, company) ? 2 : 0)
      + (/\b(?:series\s+[a-k]|(?:pre-?)?seed|raise[sd]?|funding)\b/i.test(text) ? 2 : 0) + (trustedSource(item.url, company) ? 1 : 0);
  };
  return [...new Map(items.map((item) => [item.url, item])).values()].map((item) => ({ item, score: score(item) }))
    .sort((a, b) => b.score - a.score).slice(0, limit).map((row) => row.item);
}

function validReading(value: unknown): Reading | null {
  const item = value as Record<string, unknown>;
  if (!item || !Array.isArray(item.rounds) || !Array.isArray(item.matching)) return null;
  const number = (input: unknown) => (typeof input === "number" && Number.isFinite(input) && input > 0 ? input : null);
  const accelerator = item.accelerator as Record<string, unknown> | null;
  return {
    matching: item.matching.map(Number).filter(Number.isInteger),
    rounds: (item.rounds as Array<Record<string, unknown>>).filter((round) => round && Number.isInteger(round.source)).map((round) => ({
      round: typeof round.round === "string" ? round.round : null, amountUsd: number(round.amount_usd),
      date: typeof round.date === "string" && DATE.test(round.date) ? round.date : null, source: Number(round.source),
    })),
    accelerator: accelerator && typeof accelerator.name === "string" && Number.isInteger(accelerator.source)
      ? { name: accelerator.name, batch: typeof accelerator.batch === "string" ? accelerator.batch : null, source: Number(accelerator.source) } : null,
    status: String(item.status || "private"),
  };
}

/**
 * Reads the evidence, decides, then checks the claim. When the check refuses
 * it (often: "a later round exists"), the reader gets one more try with that
 * objection, and the new claim must pass the same check.
 */
export async function readStage(company: StageCompany, evidence: StageEvidence[], deps: LlmDeps, now: Date) {
  const first = await readOnce(company, evidence, deps, now, null);
  if (first.record || !first.objection) return first;
  const second = await readOnce(company, evidence, deps, now, first.objection);
  return { ...second, notes: [...first.notes, ...second.notes.map((line) => `2nd: ${line}`)] };
}

async function readOnce(company: StageCompany, evidence: StageEvidence[], deps: LlmDeps, now: Date, objection: string | null): Promise<StageOutcome & { answered: boolean; objection?: string }> {
  if (!evidence.length) return { record: null, notes: ["no search results"], answered: true };
  const today = now.toISOString().slice(0, 10);
  const items = evidence.map((item, id) => ({ id, title: item.title.slice(0, 200), url: item.url, date: item.date?.slice(0, 10) || null, text: item.text.slice(0, 450) }));
  const profile = { name: company.name, domain: company.domain, what_it_does: company.description.slice(0, 400), industry: company.industry };
  const reading = await completeJson<Reading>({
    task: "funding_stage_v1",
    system: [
      "You find the equity funding rounds of ONE company from search results. Many company names are common words, so results often describe a different company with the same or a similar name.",
      "matching: ids of the results about exactly this company. Match by domain or by what the company does, never by name alone. When you are not sure, leave the result out.",
      "rounds: every equity round of this company that a matching result states. When results differ on the amount of one round, use the newest news story or the company's own page. round is the label the result states (pre-seed, seed, Series A to K, growth), or null when it states only an amount. Never infer a round from an amount. Leave out debt, grants, token sales, tenders and secondary sales, acquisitions, and totals raised to date.",
      "date is when the round was announced: YYYY-MM-DD, or YYYY-MM or YYYY when only that is known, or null. amount_usd is in dollars, or null. source is the id of the result that states the round; use a news story or the company's own page rather than a database when both exist.",
      "A standard accelerator cheque (Y Combinator: $125K or $500K) is not a round, whatever label a database gives it.",
      "accelerator: set it only when a matching result says the company was in an accelerator such as Y Combinator, with the batch (for example W25). status: private, acquired or public.",
    ].join("\n"),
    user: JSON.stringify({ today, company: profile, results: items, ...(objection ? { objection_to_an_earlier_reading: objection } : {}), schema: '{"matching":[0],"rounds":[{"round":"Series A","amount_usd":12000000,"date":"2025-03-04","source":0}],"accelerator":{"name":"Y Combinator","batch":"W25","source":1},"status":"private"}' }),
    maxTokens: 1_500,
    validate: validReading,
  }, deps);
  if (!reading.value) return { record: null, notes: [`no answer from the model (${reading.reason})`], answered: false };
  const { record, notes } = decideStage(company, evidence, reading.value, now);
  if (!record) return { record, notes, answered: true };

  const cited = evidence.filter((item) => item.url === record.sourceUrl);
  const check = await completeJson<{ ok: boolean; problem: string | null }>({
    task: "funding_stage_verify_v1",
    system: "You are the last check before a company's funding stage is shown to job seekers. Answer ok=true only if the evidence is about exactly this company (same domain or same business, not only the same name) and it states the claim. A missing date or amount in the claim is fine. When stage and latest_round differ, stage is the last labelled round and latest_round is a newer raise with no stated label: that is fine, also when the newer raise is smaller. Debt and convertible notes are not later rounds. A claim that names an accelerator (stage Accelerator) is right when the evidence says the company was in it and no result states a later labelled round. A later round in the other results makes it wrong. Otherwise ok=false and problem = a few words.",
    user: JSON.stringify({
      company: profile, claim: { latest_round: record.label, stage: record.stage, date: record.announcedOn },
      evidence: cited.map((item) => ({ title: item.title, url: item.url, date: item.date, text: item.text.slice(0, 900) })),
      other_results_about_it: reading.value.matching.filter((id) => evidence[id] && evidence[id].url !== record.sourceUrl).slice(0, 5).map((id) => ({ title: evidence[id].title, url: evidence[id].url, text: evidence[id].text.slice(0, 300) })),
      schema: '{"ok":true,"problem":null}',
    }),
    maxTokens: 300,
    validate: (value) => {
      const item = value as { ok?: unknown; problem?: unknown };
      return typeof item?.ok === "boolean" ? { ok: item.ok, problem: typeof item.problem === "string" ? item.problem.slice(0, 160) : null } : null;
    },
  }, deps);
  if (!check.value) return { record: null, notes: [...notes, `second check gave no answer (${check.reason})`], answered: false };
  if (!check.value.ok) return { record: null, notes: [...notes, `second check refused ${record.label} (${record.sourceUrl}): ${check.value.problem || "no reason"}`], answered: true, objection: `${record.label}: ${check.value.problem || "wrong"}` };
  return { record, notes, answered: true };
}

/** Rules on top of the model's reading: keep only stated rounds, then take the latest. */
export function decideStage(company: StageCompany, evidence: StageEvidence[], reading: Reading, now: Date): StageOutcome {
  const notes: string[] = [];
  const today = now.toISOString().slice(0, 10);
  const matching = new Set(reading.matching);
  if (reading.status !== "private") notes.push(`status: ${reading.status}`);
  const about = evidence.filter((_, id) => matching.has(id));
  const inYc = about.some((item) => YC.test(`${item.title} ${item.text} ${item.url}`));
  const rounds: Array<{ stage: string | null; amountUsd: number | null; date: string | null; exact: boolean; url: string }> = [];
  for (const round of reading.rounds) {
    const item = evidence[round.source];
    if (!item || !matching.has(round.source)) { notes.push(`dropped ${round.round}: source not about this company`); continue; }
    const text = `${item.title} ${item.text}`;
    if (!textNamesCompany(`${text} ${item.url}`, company)) { notes.push(`dropped ${round.round}: source does not name the company`); continue; }
    if (inYc && round.amountUsd && YC_CHEQUES.has(round.amountUsd)) { notes.push("dropped the Y Combinator cheque"); continue; }
    let stage = stageName(round.round);
    if (stage && !textStatesRound(text, stage)) { notes.push(`${stage} not stated in its source`); stage = null; }
    const amountUsd = round.amountUsd && textStatesAmount(text, round.amountUsd) ? round.amountUsd : null;
    if (!stage && !amountUsd) continue;
    // Every result about the company that states the same thing.
    const agree = about.filter((other) => {
      const words = `${other.title} ${other.text}`;
      return textNamesCompany(`${words} ${other.url}`, company) && (stage ? textStatesRound(words, stage) : textStatesAmount(words, amountUsd!));
    });
    const trusted = trustedSource(item.url, company) ? item : agree.find((other) => trustedSource(other.url, company));
    if (!trusted && new Set(agree.map((other) => hostOf(other.url))).size < 2) { notes.push(`dropped ${stage || "round"}: only ${hostOf(item.url)} states it`); continue; }
    const date = round.date || item.date?.slice(0, 10) || null;
    if (date && date > today) { notes.push(`dropped ${stage || "round"}: date in the future`); continue; }
    rounds.push({ stage, amountUsd, date: date ? date.padEnd(10, "-01").slice(0, 10) : null, exact: Boolean(date && date.length >= 7), url: (trusted || item).url });
  }
  rounds.sort((a, b) => (b.date || "").localeCompare(a.date || "") || ROUND_ORDER.indexOf(b.stage || "") - ROUND_ORDER.indexOf(a.stage || ""));
  // A small unlabelled SEC filing after a big round is a top-up, not the latest raise.
  const lastLabelled = rounds.find((round) => round.stage && round.amountUsd);
  const latest = rounds.find((round) => !(!round.stage && lastLabelled && hostOf(round.url) === "sec.gov" && round.amountUsd! < lastLabelled.amountUsd! / 4));
  if (latest) {
    // A newer round with no label keeps the stage of the last labelled round.
    const stage = latest.stage || rounds.find((round) => round.stage)?.stage || null;
    // A seed round from many years ago does not describe the company today.
    if ((stage === "Seed" || stage === "Pre-seed") && latest.date && now.getTime() - Date.parse(latest.date) > 6 * 365 * 86_400_000) {
      return { record: null, notes: [...notes, `${stage} from ${latest.date.slice(0, 4)} is too old to show`] };
    }
    const amount = latest.amountUsd ?? rounds.find((round) => round.stage === latest.stage && round.amountUsd)?.amountUsd ?? null;
    const label = [amount ? moneyLabel(amount) : "", latest.stage || "funding round"].filter(Boolean).join(" ");
    return {
      notes,
      record: {
        companyId: company.id, stage, label, announcedOn: latest.exact ? latest.date : null,
        amountUsd: amount, sourceUrl: latest.url, title: `${company.name} announced ${label}`,
      },
    };
  }
  const accelerator = reading.accelerator;
  const item = accelerator ? evidence[accelerator.source] : null;
  if (accelerator && item && matching.has(accelerator.source) && YC.test(`${accelerator.name} ${item.url}`) && YC.test(`${item.title} ${item.text} ${item.url}`)) {
    const batch = /^(?:[WSXF]\d{2}|(?:winter|spring|summer|fall) 20\d{2})$/i.test(accelerator.batch?.trim() || "") ? ` ${accelerator.batch!.trim()}` : "";
    return { notes, record: { companyId: company.id, stage: "Accelerator", label: `Y Combinator${batch}`, announcedOn: null, amountUsd: null, sourceUrl: item.url, title: `${company.name} joined Y Combinator${batch}` } };
  }
  return { record: null, notes: [...notes, reading.matching.length ? "results are about the company but state no round" : "no result is about this company"] };
}

const STAGES = new Set([...ROUND_ORDER, "Accelerator"]);

/** Import guard; returns the bad field's name on failure. */
export function validateCompanyFunding(value: unknown): CompanyFundingRecord | string {
  const item = value as Record<string, unknown>;
  if (!item || typeof item !== "object") return "not an object";
  if (typeof item.companyId !== "string" || !item.companyId || item.companyId.length > 200) return "companyId";
  if (item.stage !== null && !STAGES.has(String(item.stage))) return "stage";
  if (typeof item.label !== "string" || !item.label.trim() || item.label.length > 80) return "label";
  if (typeof item.title !== "string" || !item.title.trim() || item.title.length > 300) return "title";
  if (item.announcedOn !== null && (typeof item.announcedOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.announcedOn) || Number.isNaN(Date.parse(item.announcedOn)))) return "announcedOn";
  if (item.amountUsd !== null && !(Number.isFinite(item.amountUsd) && Number(item.amountUsd) > 0)) return "amountUsd";
  try { if (typeof item.sourceUrl !== "string" || new URL(item.sourceUrl).protocol !== "https:" || !isPublicSource(item.sourceUrl)) return "sourceUrl"; } catch { return "sourceUrl"; }
  return item as unknown as CompanyFundingRecord;
}
