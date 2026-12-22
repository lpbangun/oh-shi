/**
 * Daily scan for people who said they are hiring.
 *
 * Usage: tsx scripts/radar/people.ts <command> [--dry-run]
 *   scan [--days=2] [--max-calls=120]   read the pool's posts, then check job boards
 *   import-pool <file.csv>              columns: handle, name, bio
 *   import-statements <file.json>       reviewed statements (HiringStatement[])
 *   hide <handle>                       take a person off the page, keep the records
 *   delete <handle>                     delete a person and their statements for good, and refuse them later
 *
 * X searches use only Treg's free daily allowance. When it is used up the scan
 * stops; it never moves to a paid search. The LLM reads only posts that pass
 * the free rules, inside LLM_MONTHLY_BUDGET_USD and
 * PAID_MONTHLY_CAP_USD.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN, TREG_TOKEN, LLM_* (see lib/radar/llm.ts), RADAR_CACHE_DIR
 */
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkBoard } from "../../lib/people/board";
import { labelStatements, mayBeHiring, poolQueries, toStatement } from "../../lib/people/scan";
import { validateStatement, type HiringStatement, type PoolPerson } from "../../lib/people/store";
import { pacedFetcher } from "../../lib/radar/domain-resolve";
import { llmConfigFromEnv, memoryLlmCache, type LlmDeps } from "../../lib/radar/llm";
import { summarizeSpend } from "../../lib/radar/spend";
import { tregCall, tregConfigFromEnv, TregCallError } from "../../lib/radar/treg";
import { parseXSearch, type XPost } from "../../lib/radar/x-signals";
import { openRunLedger } from "./ledger";

const env = process.env;
const args = process.argv.slice(2);
const [command = "", target = ""] = args.filter((arg) => !arg.startsWith("--"));
const flag = (name: string) => Number(args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1]) || 0;
const dryRun = args.includes("--dry-run");
const now = new Date();
const runKey = `people:${now.toISOString().replace(/[:.]/g, "-")}`;
const FREE_SEARCH = "treg.x.search.posts:free";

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

async function store(kind: "pool" | "statements", records: unknown[]) {
  if (dryRun) {
    // GitHub keeps job logs, out of reach of the delete command, so names stay out of them.
    console.log(`[dry-run] would write ${records.length} ${kind}${env.GITHUB_ACTIONS ? "" : `:\n${JSON.stringify(records.slice(0, 5), null, 1)}`}`);
    return;
  }
  for (let index = 0; index < records.length; index += 200) await api("/api/internal/people", { kind, records: records.slice(index, index + 200) });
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

async function scan() {
  const tregConfig = tregConfigFromEnv(env);
  if (!tregConfig) throw new Error("TREG_TOKEN is required");
  const cacheFile = path.join(env.RADAR_CACHE_DIR || ".radar-cache", "people-seen.json");
  let seen: string[] = [];
  try { seen = JSON.parse(await readFile(cacheFile, "utf8")); } catch { /* first run */ }
  const known = new Set(seen);
  const { pool, statements } = await api<{ pool: PoolPerson[]; statements: HiringStatement[] }>("/api/internal/people");
  for (const statement of statements) known.add(statement.id);
  const people = new Map(pool.map((person) => [person.handle.toLowerCase(), person]));

  // Opens with this month's spend. If that is unknown, the ledger stops all paid calls.
  const ledger = await openRunLedger({ runKey, env });
  const llm: LlmDeps = { config: llmConfigFromEnv(env), cache: memoryLlmCache(), ledger, onError: (reason) => console.warn(`llm: ${reason.slice(0, 160)}`) };
  if (!llm.config) throw new Error("LLM_API_KEY is required: rules alone cannot tell a hiring statement from a joke");

  // Two days of overlap give each post a second chance, because one search misses about 1 post in 8.
  const since = new Date(now.getTime() - (flag("days") || 2) * 86_400_000).toISOString().slice(0, 10);
  // The raise job shares the 200 free searches a day. Start at a new place each day, so a short run does not always skip the same people.
  const all = poolQueries([...people.keys()], since);
  const start = all.length ? (Math.floor(now.getTime() / 86_400_000) * 37) % all.length : 0;
  const queries = [...all.slice(start), ...all.slice(0, start)].slice(0, flag("max-calls") || 120);
  const posts = new Map<string, XPost>();
  let calls = 0, full = 0, failures = 0, stopped = "";
  for (const query of queries) {
    try {
      calls += 1;
      const { data } = await tregCall(FREE_SEARCH, { method: "GET", query: { q: query } }, { config: tregConfig, ledger });
      const found = parseXSearch(data).posts;
      if (found.length >= 20) full += 1;
      for (const post of found) posts.set(post.id, { ...post, authorBio: post.authorBio || people.get(post.authorHandle.toLowerCase())?.bio || "" });
      failures = 0;
    } catch (error) {
      failures += 1;
      console.warn(`search failed: ${(error as Error).message}`);
      if (error instanceof TregCallError && error.tregRefusal && [402, 429].includes(error.status)) { stopped = "free allowance used up"; break; }
      if (failures >= 5) { stopped = "5 searches failed in a row"; break; }
    }
  }
  const fresh = [...posts.values()].filter((post) => !known.has(post.id) && people.has(post.authorHandle.toLowerCase()));
  const maybe = fresh.filter(mayBeHiring);
  const { labels, failed } = await labelStatements(maybe, llm);
  const found = maybe.filter((post) => labels.has(post.id)).map((post) => ({ post, statement: toStatement(post, labels.get(post.id)!, people.get(post.authorHandle.toLowerCase())) }));

  // New statements first, then earlier ones: a role can reach the board days after the post.
  const fetcher = pacedFetcher(fetch, { timeoutMs: 15_000 });
  const checked: HiringStatement[] = [];
  for (const { post, statement } of found) checked.push(await checkBoard(statement, { bio: post.authorBio, text: post.text }, { fetcher, llm, now }));
  for (const statement of statements.filter((item) => item.boardStatus !== "posted")) {
    checked.push(await checkBoard(statement, { bio: people.get(statement.personHandle)?.bio || "", text: "" }, { fetcher, llm, now }));
  }
  const valid = checked.map(validateStatement).filter((item): item is HiringStatement => typeof item !== "string");
  await store("statements", valid);
  const spend = summarizeSpend(ledger.entries);
  // Paid use counts against the monthly caps in a dry run too.
  await ledger.save();
  if (!dryRun) {
    const retry = new Set(failed);
    await mkdir(path.dirname(cacheFile), { recursive: true });
    await writeFile(cacheFile, JSON.stringify([...new Set([...seen, ...fresh.map((post) => post.id).filter((id) => !retry.has(id))])].slice(-10_000)));
  }
  const report = {
    people: people.size, searches: calls, planned: queries.length, stopped: stopped || null, full_pages: full,
    posts: posts.size, read_by_llm: maybe.length, llm_failed: failed.length, new_statements: found.length,
    unposted: checked.filter((item) => item.boardStatus === "unposted").length, board_unknown: checked.filter((item) => item.boardStatus === "unknown").length,
    llm_usd: spend.reduce((sum, item) => sum + item.usd, 0),
  };
  console.log(JSON.stringify(report, null, 2));
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `## People hiring\n\n${Object.entries(report).map(([key, value]) => `- ${key}: ${value}`).join("\n")}\n`);
  if (!posts.size || (maybe.length && failed.length === maybe.length)) process.exitCode = 1;
}

async function main() {
  if (command === "scan") return scan();
  if (command === "import-pool") return store("pool", parseCsv(await readFile(target, "utf8")).map(({ handle, name, bio }) => ({ handle, name, bio })));
  if (command === "import-statements") return store("statements", JSON.parse(await readFile(target, "utf8")));
  if (command === "hide" && target) return void await api("/api/internal/people", { kind: "hide", handle: target });
  if (command === "delete" && target) return void console.log(JSON.stringify(await api("/api/internal/people", { kind: "delete", handle: target })));
  throw new Error("Usage: people.ts scan | import-pool <csv> | import-statements <json> | hide <handle> | delete <handle>");
}

main().catch((error) => { console.error(error); process.exit(1); });
