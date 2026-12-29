/**
 * Latest raise and funding stage for each tracked company.
 *
 * Usage: tsx scripts/radar/funding-stage.ts [--mode=dry-run|write|apply] [--max=N]
 *   dry-run: look companies up, print the results and keep them in a pending file.
 *   apply:   write the pending file from the last dry run, no new search or LLM call.
 *            FUNDING_STAGE_SKIP (company ids, comma-separated) leaves rows out; in a dry run it looks them up again.
 *   write:   look up and write at once (the daily run).
 *
 * Free TinyFish search (30 a minute) and the raises table give the evidence;
 * the LLM reads it (about $0.005 a company); lib/radar/funding-stage.ts decides.
 * A company is looked up again after 30 days, or at once after a newer raise.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, TINYFISH_API_KEY, LLM_* (lib/radar/llm.ts),
 *      LLM_MODEL_FALLBACK (retry model when a reply is unusable), RADAR_CACHE_DIR.
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  homepageProfile, parseSearchResults, PLACEHOLDER_PROFILE, raiseEvidence, raisesFor, raisesToAdd, rankEvidence, readStage, stageQueries, stageTargets,
  type CompanyFundingRecord, type CompanyRaise, type StageCompany, type StageEvidence, type StageRaise,
} from "../../lib/radar/funding-stage";
import { readablePage } from "../../lib/page-text";
import { llmConfigFromEnv, memoryLlmCache, type LlmDeps } from "../../lib/radar/llm";
import { paidStepsOff, summarizeSpend } from "../../lib/radar/spend";
import { openRunLedger } from "./ledger";

const env = process.env;
const flag = (name: string) => process.argv.slice(2).find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
const mode = flag("mode") || "dry-run";
if (!["dry-run", "write", "apply"].includes(mode)) throw new Error(`Unknown mode "${mode}"`);
const now = new Date();
const today = now.toISOString().slice(0, 10);
const runKey = `funding-stage:${now.toISOString().replace(/[:.]/g, "-")}`;
const deadline = Date.now() + 40 * 60_000;
const dir = env.RADAR_CACHE_DIR || ".funding-stage";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function required(name: string) {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

async function api<T>(pathname: string, body?: unknown): Promise<T> {
  const response = await fetch(`${required("OH_SHI_BASE_URL").replace(/\/+$/, "")}${pathname}`, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${required("OH_SHI_INGEST_TOKEN")}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${pathname} -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return response.json() as Promise<T>;
}

async function context<T>(part: string) {
  const rows: T[] = [];
  for (let offset: number | null = 0; offset !== null;) {
    const page: { rows: T[]; next_offset: number | null } = await api(`/api/internal/radar/context?part=${part}&offset=${offset}`);
    rows.push(...page.rows);
    offset = page.next_offset;
  }
  return rows;
}

const send = async (kind: string, records: unknown[]) => records.length
  ? (await api<{ stored: number }>("/api/internal/radar/import", { kind, run_key: runKey, records })).stored : 0;

async function readJson<T>(name: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(path.join(dir, name), "utf8")) as T; } catch { return fallback; }
}
async function saveJson(name: string, value: unknown) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), JSON.stringify(value));
}

const skipIds = () => new Set((env.FUNDING_STAGE_SKIP || "").split(",").map((id) => id.trim()).filter(Boolean));

type Pending = { records: CompanyFundingRecord[]; lookedUp: string[] };

async function apply() {
  const pending = await readJson<Pending>("pending.json", { records: [], lookedUp: [] });
  if (!pending.records.length) throw new Error("No pending results; do a dry run first.");
  const skip = skipIds();
  // Rows a person corrected by hand, each with its source.
  const reviewed = JSON.parse(await readFile("scripts/radar/funding-stage-reviewed.json", "utf8")) as CompanyFundingRecord[];
  const fixed = new Set(reviewed.map((record) => record.companyId));
  const records = [...pending.records.filter((record) => !skip.has(record.companyId) && !fixed.has(record.companyId)), ...reviewed];
  const updated = await send("company_funding", records);
  const state = await readJson<Record<string, string>>("looked-up.json", {});
  for (const id of pending.lookedUp) state[id] = today;
  await saveJson("looked-up.json", state);
  await saveJson("pending.json", { records: [], lookedUp: [] });
  console.log(JSON.stringify({ run_key: runKey, sent: records.length, reviewed: reviewed.length, skipped: pending.records.length + reviewed.length - records.length, updated }));
}

async function lookUp() {
  const off = paidStepsOff(env);
  if (off.has("funding-stage") || off.has("llm")) { console.log("PAID_STEPS_OFF stops this job; nothing was looked up."); return; }
  const key = required("TINYFISH_API_KEY");
  // LLM spend so far this month comes first, so the monthly budget holds.
  const ledger = await openRunLedger({ runKey, env });
  const config = llmConfigFromEnv(env);
  if (!config) throw new Error("LLM_API_KEY is required");
  if (await ledger.spentThisMonth("llm") >= config.monthlyBudgetUsd || await ledger.spentTotal() >= ledger.totalCapUsd) {
    console.log(`::warning title=Funding stage::Money limit: the AI money left this month is kept for the daily post scans (this job may use $${config.monthlyBudgetUsd.toFixed(2)}). Nothing was looked up.`);
    return;
  }
  const errors: Record<string, number> = {};
  const count = (reason: string) => { errors[reason.slice(0, 120)] = (errors[reason.slice(0, 120)] || 0) + 1; };
  const llm: LlmDeps = { config, cache: memoryLlmCache(), ledger, onError: count };
  const fallback = env.LLM_MODEL_FALLBACK?.trim();
  const retry: LlmDeps | null = fallback ? { ...llm, config: { ...config, models: { fast: fallback, smart: fallback } } } : null;

  const [companies, raises] = await Promise.all([context<StageCompany>("companies"), context<StageRaise>("raises")]);
  const lookedUp = await readJson<Record<string, string>>("looked-up.json", {});
  // A dry run adds to the pending results of the one before; only the gaps are looked up again.
  const pending = mode === "dry-run" ? await readJson<Pending>("pending.json", { records: [], lookedUp: [] }) : { records: [], lookedUp: [] };
  // Rows a person rejected: drop them and look the company up again.
  pending.records = pending.records.filter((record) => !skipIds().has(record.companyId));
  const held = new Set(pending.records.map((record) => record.companyId));
  const targets = stageTargets(companies, raises, lookedUp, now).filter((company) => !held.has(company.id)).slice(0, Number(flag("max")) || 120);
  console.log(`${companies.length} companies, ${raises.length} raises, ${targets.length} to look up; ${config.models.fast} reasoning=${config.reasoningEffort}`);

  let nextSlot = Date.now();
  let searches = 0;
  let failedSearches = 0;
  const search = async (query: string): Promise<StageEvidence[]> => {
    const wait = Math.max(0, nextSlot - Date.now());
    nextSlot = Math.max(nextSlot, Date.now()) + 2_200;
    await sleep(wait);
    searches += 1;
    const url = new URL("https://api.search.tinyfish.ai");
    url.searchParams.set("query", query);
    url.searchParams.set("language", "en");
    try {
      const response = await fetch(url, { headers: { "X-API-Key": key, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`tinyfish http_${response.status}`);
      return parseSearchResults(await response.json(), now);
    } catch (error) {
      failedSearches += 1;
      count((error as Error).message);
      return [];
    }
  };
  const describe = async (company: StageCompany) => {
    if (company.description && !PLACEHOLDER_PROFILE.test(company.description)) return company.description;
    try {
      const response = await fetch(`https://${company.domain}/`, { headers: { "User-Agent": "OH-SHI/1.0 radar (https://ohshi.work/about)", Accept: "text/html" }, signal: AbortSignal.timeout(20_000) });
      return response.ok ? homepageProfile(readablePage((await response.text()).slice(0, 1_000_000))) : "";
    } catch { return ""; }
  };

  const records: CompanyFundingRecord[] = [];
  const answered: string[] = [];
  const lines: string[] = [];
  const queue = [...targets];
  await Promise.all(Array.from({ length: 12 }, async () => {
    for (let next = queue.shift(); next && Date.now() < deadline; next = queue.shift()) {
      const company = { ...next, description: await describe(next) };
      const hits: StageEvidence[] = [];
      for (const query of stageQueries(company)) hits.push(...await search(query));
      const evidence = [...raisesFor(company, raises).map(raiseEvidence), ...rankEvidence(hits, company)];
      let outcome = await readStage(company, evidence, llm, now);
      if (!outcome.answered && retry) outcome = await readStage(company, evidence, retry, now);
      if (hits.length && outcome.answered) answered.push(company.id);
      if (outcome.record) records.push(outcome.record);
      const record = outcome.record;
      const line = `STAGE ${company.id} ${company.name} (${company.domain}) | ${record ? `${record.stage || "stage unknown"} | ${record.label} | ${record.announcedOn || "no date"} | ${record.sourceUrl}` : "none"} | ${company.description.slice(0, 70)} | ${outcome.notes.join("; ")}`;
      console.log(line);
      lines.push(line);
    }
  }));

  await saveJson("pending.json", mode === "write" ? { records: [], lookedUp: [] } : { records: [...pending.records, ...records], lookedUp: [...new Set([...pending.lookedUp, ...answered])] } satisfies Pending);
  let updated: number | null = null;
  if (mode === "write") {
    updated = await send("company_funding", records);
    for (const id of answered) lookedUp[id] = today;
    await saveJson("looked-up.json", lookedUp);
  }
  // Paid use counts against the monthly budget in every mode.
  const spent = summarizeSpend(ledger.entries);
  await ledger.save();
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `## Funding stages (${mode})\n\n${lines.sort().map((line) => `- ${line.slice(6)}`).join("\n")}\n`);
  console.log(JSON.stringify({ run_key: runKey, mode, targets: targets.length, answered: answered.length, found: records.length, updated, searches, errors, spent }, null, 1));
  // Red when a source is broken, so the owner gets an email.
  if (searches && failedSearches / searches > 0.5) throw new Error("More than half of the searches failed.");
  if (targets.length >= 5 && answered.length / targets.length < 0.5) throw new Error("More than half of the companies got no answer.");
}

/** Rounds that only the company page has go to the Raises page too. No search, no AI. */
async function fillRaises() {
  const [found, raises] = await Promise.all([context<CompanyRaise>("company-raises"), context<StageRaise>("raises")]);
  const missing = raisesToAdd(found, raises).slice(0, 100);
  for (const raise of missing) console.log(`RAISE ${raise.companyName} (${raise.companyDomain}) | ${raise.roundType} | ${raise.amountUsd ?? "no amount"} | ${raise.announcedOn} | ${raise.evidenceUrl}`);
  const stored = mode === "dry-run" ? null : await send("raises", missing);
  console.log(JSON.stringify({ company_raises: found.length, missing_from_raises: missing.length, stored }));
}

(mode === "apply" ? apply() : lookUp()).then(fillRaises).catch((error) => {
  console.error(error);
  process.exit(1);
});
