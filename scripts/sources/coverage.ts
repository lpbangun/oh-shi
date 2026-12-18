/**
 * Coverage test: how many hiring companies can the source registry find a
 * verified job board for, and which source found each one?
 *
 *   pnpm exec tsx scripts/sources/coverage.ts
 *
 * Population: the same YC sample as the Dec 2026 audit (active, US/CA, batch
 * 2022+, flagged hiring, seed 12345), where a plain fetch saw no jobs for 113
 * of 300. Every free web adapter runs for every company ("all" mode) so the
 * report shows overlap and what each source adds alone. The browser renderer
 * only runs for companies nothing else found. Paid adapters run only with
 * SOURCE_PAID=1 (Treg job index, ~$0.000016-0.002 a company, capped by
 * SOURCE_BUDGET_USD).
 *
 * Env: COVERAGE_SIZE (300), COVERAGE_CONCURRENCY (6), plus registry flags.
 */
import { resolveCompany, type ResolveResult } from "../../lib/sources/registry";
import { loadYcDirectory, makeContext, nodeAdapters, pct, pool, summary, writeReport, ycIdentity, ycSample } from "./shared";

async function main() {
  const size = Number(process.env.COVERAGE_SIZE) || 300;
  const sample = ycSample(await loadYcDirectory(), size);
  const companies = sample.map(ycIdentity).filter((item): item is NonNullable<typeof item> => Boolean(item));
  const { adapters, close } = nodeAdapters();
  const context = makeContext();
  const cheap = adapters.filter((adapter) => adapter.id !== "render");
  const render = adapters.find((adapter) => adapter.id === "render");
  console.log(`sample=${companies.length} adapters=${adapters.map((adapter) => adapter.id).join(",")}`);

  const results: ResolveResult[] = [];
  // Finish and report before the job's timeout instead of losing everything.
  const deadline = Date.now() + (Number(process.env.COVERAGE_DEADLINE_MIN) || 55) * 60_000;
  const renderDeadline = deadline + 10 * 60_000;
  try {
    await pool(companies, Number(process.env.COVERAGE_CONCURRENCY) || 8, async (company) => {
      if (Date.now() > deadline) return;
      const result = await resolveCompany(company, cheap, context, "all");
      results.push(result);
      const line = result.runs.map((run) => `${run.adapter}=${run.verified ? `${run.verified.provider}:${run.verified.boardId}` : run.error ? "err" : "-"}`).join(" ");
      console.log(`${company.domain}: ${line}`);
    });
    if (render) {
      const missing = results.filter((result) => !result.board);
      console.log(`render pass for ${missing.length} companies`);
      await pool(missing, Number(process.env.RENDER_CONCURRENCY) || 4, async (result) => {
        if (Date.now() > renderDeadline) return;
        const rendered = await resolveCompany(result.company, [render], context, "first");
        result.runs.push(...rendered.runs);
        if (rendered.board) {
          result.board = rendered.board;
          result.foundBy = "render";
        }
        result.structuredUrl ||= rendered.structuredUrl;
        console.log(`${result.company.domain}: render=${rendered.board ? `${rendered.board.provider}:${rendered.board.boardId}` : rendered.structuredUrl ? "json-ld" : rendered.runs[0]?.error || "-"}`);
      });
    }
  } finally {
    await close();
  }

  const total = results.length;
  const found = results.filter((result) => result.board);
  const structuredOnly = results.filter((result) => !result.board && result.structuredUrl);
  const ids = adapters.map((adapter) => adapter.id);
  const foundBy = (id: string) => results.filter((result) => result.runs.some((run) => run.adapter === id && run.verified));
  const onlyBy = (id: string) => results.filter((result) => {
    const hits = result.runs.filter((run) => run.verified).map((run) => run.adapter);
    return hits.length > 0 && hits.every((hit) => hit === id);
  });
  const providers = new Map<string, number>();
  for (const result of found) providers.set(result.board!.provider, (providers.get(result.board!.provider) || 0) + 1);

  const lines = [
    "## Source coverage (YC hiring sample)",
    "",
    `Checked ${total} of ${companies.length} sampled companies before the deadline.`,
    `Verified board with at least one US-eligible job: **${found.length}/${total} (${pct(found.length, total)})**`,
    `JSON-LD jobs on the company's own page only (not yet verifiable statically): ${structuredOnly.length}`,
    `Nothing found: ${total - found.length - structuredOnly.length} (${pct(total - found.length - structuredOnly.length, total)})`,
    `Paid spend: $${context.spend.usd.toFixed(5)}`,
    "",
    "| source | found | only source that found it | median ms | requests |",
    "|---|---|---|---|---|",
  ];
  for (const id of ids) {
    const runs = results.flatMap((result) => result.runs.filter((run) => run.adapter === id));
    const ms = runs.map((run) => run.ms).sort((a, b) => a - b);
    lines.push(`| ${id} | ${foundBy(id).length} | ${onlyBy(id).length} | ${ms[Math.floor(ms.length / 2)] ?? "-"} | ${runs.reduce((sum, run) => sum + run.requests, 0)} |`);
  }
  lines.push("", "Boards by ATS: " + [...providers.entries()].sort((a, b) => b[1] - a[1]).map(([provider, count]) => `${provider} ${count}`).join(", "));
  lines.push("", "<details><summary>Still missing</summary>", "", "| company | notes |", "|---|---|");
  for (const result of results.filter((item) => !item.board)) {
    const notes = result.runs.map((run) => `${run.adapter}: ${run.error || run.note || "-"}`).join("; ");
    lines.push(`| ${result.company.name} (${result.company.domain}) | ${notes.replace(/\|/g, "/").slice(0, 400)} |`);
  }
  lines.push("", "</details>");
  summary(lines.join("\n"));
  writeReport("artifacts/sources/coverage.json", JSON.stringify({
    at: new Date().toISOString(), total, found: found.length, structuredOnly: structuredOnly.length,
    spendUsd: context.spend.usd, results,
  }, null, 2));
}

main().catch((error) => { console.error(error); process.exit(1); });
