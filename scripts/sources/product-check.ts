/**
 * End-to-end check of the live product on real data (free, public API only).
 *
 *   OH_SHI_BASE_URL=https://... pnpm exec tsx scripts/sources/product-check.ts
 *
 * Answers: is data flowing (fresh refresh, jobs, raises), and do the stale /
 * ghost signals actually have the inputs they need (closed roles for reposts,
 * headcount history, publish dates), or are they scoring on age alone?
 */
import { summary, writeReport } from "./shared";

type Json = Record<string, unknown>;
const base = (process.env.OH_SHI_BASE_URL || "").replace(/\/+$/, "");

async function get(path: string): Promise<{ status: number; body: Json | null; ms: number }> {
  const started = Date.now();
  try {
    const response = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(60_000) });
    const text = await response.text();
    let body: Json | null = null;
    try { body = JSON.parse(text) as Json; } catch { body = { raw: text.slice(0, 200) }; }
    return { status: response.status, body, ms: Date.now() - started };
  } catch (error) {
    return { status: 0, body: { error: (error as Error).message }, ms: Date.now() - started };
  }
}

const listIn = (body: Json | null, keys: string[]): Json[] => {
  for (const key of keys) {
    const value = (body as Json | null)?.[key] ?? ((body as Json | null)?.data as Json | undefined)?.[key];
    if (Array.isArray(value)) return value as Json[];
  }
  return Array.isArray(body?.data) ? body!.data as Json[] : [];
};
const days = (iso: unknown) => typeof iso === "string" && Number.isFinite(Date.parse(iso))
  ? (Date.now() - Date.parse(iso)) / 86_400_000 : null;
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : null;
};

async function main() {
  if (!base) throw new Error("OH_SHI_BASE_URL is required");
  const lines = ["## Live product check", "", `Base: ${base}`, ""];
  const issues: string[] = [];

  const coverage = await get("/api/v1/coverage");
  lines.push(`- /coverage: HTTP ${coverage.status} (${coverage.ms} ms) ${JSON.stringify(coverage.body).slice(0, 600)}`);
  if (coverage.status !== 200) issues.push(`coverage endpoint HTTP ${coverage.status}`);

  const companies = await get("/api/v1/companies");
  const companyRows = listIn(companies.body, ["companies"]);
  const withJobs = companyRows.filter((row) => Number(row.openJobCount) > 0).length;
  lines.push(`- /companies: HTTP ${companies.status}, ${companyRows.length} companies, ${withJobs} with open jobs`);
  if (companies.status !== 200) issues.push(`companies endpoint HTTP ${companies.status}`);

  // Jobs: page through up to 3,000 to measure ages and date quality.
  const jobs: Json[] = [];
  let cursor: string | null = null;
  let jobsStatus = 0;
  for (let page = 0; page < 30; page += 1) {
    const response = await get(`/api/v1/jobs?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    jobsStatus = response.status;
    if (response.status !== 200) break;
    const rows = listIn(response.body, ["jobs"]);
    jobs.push(...rows);
    cursor = (response.body?.next_cursor ?? (response.body?.page as Json | undefined)?.next_cursor ??
      (response.body?.meta as Json | undefined)?.next_cursor ?? null) as string | null;
    if (!cursor || !rows.length) break;
  }
  const sample = jobs[0] || {};
  const published = jobs.map((job) => days(job.publishedAt ?? job.published_at)).filter((value): value is number => value !== null);
  const firstSeen = jobs.map((job) => days(job.firstSeenAt ?? job.first_seen_at)).filter((value): value is number => value !== null);
  const ages = jobs.map((job) => days(job.publishedAt ?? job.published_at) ?? days(job.firstSeenAt ?? job.first_seen_at)).filter((value): value is number => value !== null);
  const statuses = new Map<string, number>();
  for (const job of jobs) statuses.set(String(job.status ?? "?"), (statuses.get(String(job.status ?? "?")) || 0) + 1);
  lines.push(`- /jobs: HTTP ${jobsStatus}, read ${jobs.length}; fields: ${Object.keys(sample).join(", ")}`);
  lines.push(`  - with publish date: ${published.length}, with first-seen: ${firstSeen.length}; median age ${median(ages)} days; 90+ days: ${ages.filter((age) => age > 90).length}; over 1 year: ${ages.filter((age) => age > 365).length}; status: ${JSON.stringify(Object.fromEntries(statuses))}`);
  const newestSeen = firstSeen.length ? Math.min(...firstSeen) : null;
  lines.push(`  - newest first-seen: ${newestSeen === null ? "n/a" : `${newestSeen.toFixed(1)} days ago`} (tells whether refresh is adding roles)`);
  if (newestSeen !== null && newestSeen > 3) issues.push(`no new role seen in ${newestSeen.toFixed(1)} days: refresh may be stalled`);
  if (jobsStatus !== 200) issues.push(`jobs endpoint HTTP ${jobsStatus}`);

  const ghost = await get("/api/v1/trackers?view=ghost&limit=100");
  const ghostRows = listIn(ghost.body, ["trackers"]);
  const receiptsOf = (row: Json) => {
    const tracker = (row.ghost ?? row.ghost_json ?? row) as Json;
    return (Array.isArray(tracker.receipts) ? tracker.receipts : []) as Json[];
  };
  const metric = (row: Json, name: string) => receiptsOf(row).find((item) => item.metric === name)?.value;
  const withReposts = ghostRows.filter((row) => Number(metric(row, "reposts_180_days")) > 0).length;
  const withLinkedIn = ghostRows.filter((row) => metric(row, "linkedin_reposts_180_days") !== undefined).length;
  const withHeadcount = ghostRows.filter((row) => receiptsOf(row).some((item) => /headcount/i.test(String(item.metric)))).length;
  const scores = ghostRows.map((row) => Number(row.ghost_score ?? (row.ghost as Json | undefined)?.score)).filter(Number.isFinite);
  lines.push(`- /trackers?view=ghost: HTTP ${ghost.status}, ${ghostRows.length} scored companies; score median ${median(scores)}, max ${scores.length ? Math.max(...scores) : "n/a"}`);
  lines.push(`  - inputs present: board reposts >0 for ${withReposts}, LinkedIn repost receipts for ${withLinkedIn}, headcount receipts for ${withHeadcount}`);
  if (ghostRows[0]) lines.push(`  - top row keys: ${Object.keys(ghostRows[0]).join(", ")}; receipts: ${receiptsOf(ghostRows[0]).map((item) => `${item.metric}=${item.value}`).join(", ")}`);
  if (ghost.status !== 200) issues.push(`ghost trackers HTTP ${ghost.status}`);
  else if (!ghostRows.length) issues.push("no ghost scores computed (tracker job not running or no data)");
  else {
    if (!withReposts) issues.push("no company shows a board repost: closed-role history is missing or reposts are not detected");
    if (!withHeadcount) issues.push("no headcount receipts: 'keeps posting vs headcount' is not being measured");
  }

  const expected = await get("/api/v1/trackers?view=expected&limit=100");
  const expectedCount = listIn(expected.body, ["trackers"]).length;
  lines.push(`- /trackers?view=expected: HTTP ${expected.status}, ${expectedCount} companies with an expected hiring window`);
  if (expected.status === 200 && !expectedCount) issues.push("no expected-hiring windows: raises are not reaching the Expected tracker");

  const raises = await get("/api/v1/raises");
  const raiseRows = listIn(raises.body, ["raises"]);
  const raiseDates = raiseRows.map((row) => days(row.announcedAt ?? row.announced_at ?? row.date ?? row.raisedAt)).filter((value): value is number => value !== null);
  const raisesWithDomain = raiseRows.filter((row) => typeof row.company_domain === "string" && row.company_domain).length;
  if (raiseRows.length && !raisesWithDomain) issues.push("no raise has a company domain, so raises cannot be sent to board discovery");
  lines.push(`- /raises: HTTP ${raises.status}, ${raiseRows.length} raises (${raisesWithDomain} with a company domain); newest ${raiseDates.length ? `${Math.min(...raiseDates).toFixed(1)} days ago` : "n/a"}; fields: ${Object.keys(raiseRows[0] || {}).join(", ")}`);
  if (raises.status !== 200) issues.push(`raises endpoint HTTP ${raises.status}`);

  lines.push("", issues.length ? "### Problems" : "### No problems found", "", ...issues.map((issue) => `- ${issue}`));
  summary(lines.join("\n"));
  writeReport("artifacts/sources/product-check.json", JSON.stringify({ at: new Date().toISOString(), issues, jobsRead: jobs.length, ghost: ghostRows.slice(0, 5), raiseSample: raiseRows.slice(0, 3) }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
