/**
 * Repost vs headcount check. Free: reads our own job history and stored
 * headcount snapshots through the protected context API. No Treg, no LLM.
 *
 * Env: OH_SHI_BASE_URL, OH_SHI_INGEST_TOKEN
 * Optional: REPOST_MAX_GAP_DAYS (default 45), REPOST_OUT (JSON path, default repost-check.json)
 * Writes a markdown table to GITHUB_STEP_SUMMARY when set.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { renderRepostReport, repostReport, type HeadcountRow, type JobEvent, type LinkedInRepostRow, type RepostJob } from "../../lib/radar/reposts";

const baseUrl = (process.env.OH_SHI_BASE_URL || "").replace(/\/$/, "");
const token = process.env.OH_SHI_INGEST_TOKEN || "";
if (!baseUrl || !token) throw new Error("Set OH_SHI_BASE_URL and OH_SHI_INGEST_TOKEN.");

async function context<T>(part: string): Promise<T[]> {
  const rows: T[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const response = await fetch(`${baseUrl}/api/internal/radar/context?part=${part}&offset=${offset}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`context ${part} -> HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const page = await response.json() as { rows: T[]; next_offset: number | null };
    rows.push(...page.rows);
    offset = page.next_offset;
  }
  return rows;
}

async function main() {
  const now = new Date();
  const [jobs, events, headcount, linkedin] = await Promise.all([
    context<RepostJob>("jobs"),
    context<JobEvent>("job-events"),
    context<HeadcountRow>("headcount"),
    context<LinkedInRepostRow>("linkedin-postings"),
  ]);
  const report = repostReport(jobs, events, headcount, now, {
    maxGapDays: Number(process.env.REPOST_MAX_GAP_DAYS) || 45, linkedin,
  });
  const markdown = renderRepostReport(report);
  console.log(`jobs=${jobs.length} events=${events.length} headcount=${headcount.length} linkedin=${linkedin.length}`);
  console.log(markdown);
  writeFileSync(process.env.REPOST_OUT || "repost-check.json", JSON.stringify(report, null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
