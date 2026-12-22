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
import { registrableDomain } from "../../lib/domain-registry";
import { resolveCompany, type CompanyIdentity, type ResolveResult } from "../../lib/sources/registry";
import { loadYcDirectory, makeContext, nodeAdapters, pct, pool, retryRateLimited, summary, writeReport, ycIdentity, ycSample } from "./shared";

type Row = Record<string, unknown>;
const str = (row: Row, keys: string[]) => {
  for (const key of keys) if (typeof row[key] === "string" && row[key]) return row[key] as string;
  return "";
};

function identityFromRow(row: Row): CompanyIdentity | null {
  const site = str(row, ["websiteUrl", "website_url", "website", "careersUrl", "url"]);
  const rawDomain = str(row, ["domain", "companyDomain", "company_domain", "normalizedDomain"]) ||
    (site ? (() => { try { return new URL(site).hostname; } catch { return ""; } })() : "");
  const domain = registrableDomain(rawDomain);
  if (!domain) return null;
  const name = str(row, ["companyName", "company_name", "name", "company"]) || domain.split(".")[0];
  return { name, domain, websiteUrl: site && /^https:/.test(site) && !/careers|jobs/.test(site) ? site : `https://${domain}/` };
}

/**
 * Populations:
 *  yc       YC hiring sample (default; same as the Dec audit)
 *  raises   recently funded companies from the live /api/v1/raises (mostly non-YC)
 *  queue    the prod registry's unplaced companies (internal headless-queue; needs OH_SHI_INGEST_TOKEN)
 *  empty    tracked companies whose board currently shows 0 open jobs
 */
async function population(kind: string, size: number): Promise<CompanyIdentity[]> {
  if (kind === "yc") {
    return ycSample(await loadYcDirectory(), size).map(ycIdentity).filter((item): item is CompanyIdentity => Boolean(item));
  }
  const base = (process.env.OH_SHI_BASE_URL || "").replace(/\/+$/, "");
  if (!base) throw new Error(`COVERAGE_POPULATION=${kind} needs OH_SHI_BASE_URL`);
  const rowsOf = (body: Row, key: string) =>
    (Array.isArray(body[key]) ? body[key] : Array.isArray(body.data) ? body.data : Array.isArray((body.data as Row | undefined)?.[key]) ? (body.data as Row)[key] : []) as Row[];
  let rows: Row[] = [];
  if (kind === "raises") {
    const body = await fetch(`${base}/api/v1/raises`).then((response) => response.json()) as Row;
    rows = rowsOf(body, "raises");
  } else if (kind === "queue") {
    const token = process.env.OH_SHI_INGEST_TOKEN || "";
    if (!token) throw new Error("COVERAGE_POPULATION=queue needs OH_SHI_INGEST_TOKEN");
    const response = await fetch(`${base}/api/internal/discovery/headless-queue?limit=${Math.min(500, size)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`headless-queue HTTP ${response.status}`);
    rows = rowsOf(await response.json() as Row, "rows");
  } else if (kind === "empty") {
    const body = await fetch(`${base}/api/v1/companies`).then((response) => response.json()) as Row;
    rows = rowsOf(body, "companies").filter((row) => !Number(row.openJobCount));
  } else {
    throw new Error(`unknown COVERAGE_POPULATION ${kind}`);
  }
  const seen = new Set<string>();
  const companies: CompanyIdentity[] = [];
  for (const row of rows) {
    const identity = identityFromRow(row);
    if (!identity || seen.has(identity.domain)) continue;
    seen.add(identity.domain);
    companies.push(identity);
  }
  console.log(`population ${kind}: ${rows.length} rows, ${companies.length} usable domains`);
  return companies.slice(0, size);
}

async function main() {
  const size = Number(process.env.COVERAGE_SIZE) || 300;
  const kind = process.env.COVERAGE_POPULATION || "yc";
  const companies = await population(kind, size);
  if (kind !== "yc") {
    // Give non-YC rows a YC slug when the directory knows them.
    try {
      const yc = new Map((await loadYcDirectory()).map(ycIdentity).filter((item): item is CompanyIdentity => Boolean(item)).map((item) => [item.domain, item.ycSlug]));
      for (const company of companies) company.ycSlug ||= yc.get(company.domain) || null;
    } catch { /* optional */ }
  }
  const { adapters, close } = nodeAdapters();
  const context = makeContext();
  const cheap = adapters.filter((adapter) => adapter.id !== "render");
  const render = adapters.find((adapter) => adapter.id === "render");
  console.log(`sample=${companies.length} adapters=${adapters.map((adapter) => adapter.id).join(",")}`);

  const results: ResolveResult[] = [];
  // Finish and report before the job's timeout instead of losing everything.
  const deadline = Date.now() + (Number(process.env.COVERAGE_DEADLINE_MIN) || 55) * 60_000;
  const renderDeadline = deadline + 15 * 60_000;
  try {
    await pool(companies, Number(process.env.COVERAGE_CONCURRENCY) || 8, async (company) => {
      if (Date.now() > deadline) return;
      const result = await resolveCompany(company, cheap, context, "all");
      results.push(result);
      const line = result.runs.map((run) => `${run.adapter}=${run.verified ? `${run.verified.provider}:${run.verified.boardId}` : run.error ? "err" : "-"}`).join(" ");
      console.log(`${company.domain}: ${line}`);
    });
    const slow = await retryRateLimited(results, cheap, context, deadline + 5 * 60_000);
    console.log(`rate-limit retry: tried=${slow.tried} recovered=${slow.recovered}`);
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
    `## Source coverage: ${kind} population`,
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

// Exit explicitly: a leftover browser process or socket must not hold the job open.
main().then(() => process.exit(process.exitCode ?? 0), (error) => { console.error(error); process.exit(1); });
