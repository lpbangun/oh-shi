/**
 * Job-board coverage audit (free: public API + company career pages only).
 *
 *   OH_SHI_BASE_URL=https://... pnpm tsx scripts/radar/coverage-audit.ts
 *
 * For every tracked company: which ATS serves its board, whether we have an
 * adapter for it, and what the careers page shows when no ATS is linked.
 */
import { detectAtsCandidatesFromHtml, detectAtsCandidatesFromLinks } from "../../lib/ats-adapters";

const SUPPORTED = new Set(["ashby", "greenhouse", "lever", "workable", "recruitee", "personio", "smartrecruiters"]);

// Hosts and embeds of boards we have no adapter for yet.
const UNSUPPORTED: Array<[string, RegExp]> = [
  ["workday", /myworkdayjobs\.com|\.wd\d+\.myworkday/i],
  ["bamboohr", /\.bamboohr\.com\/(careers|jobs)/i],
  ["rippling", /ats\.rippling\.com|rippling\.com\/[^"']*\/jobs/i],
  ["teamtailor", /\.teamtailor\.com|teamtailor-cdn/i],
  ["jazzhr", /\.applytojob\.com|jazzhr/i],
  ["breezy", /\.breezy\.hr/i],
  ["gem", /jobs\.gem\.com/i],
  ["dover", /app\.dover\.(io|com)\/(jobs|apply)/i],
  ["icims", /\.icims\.com/i],
  ["jobvite", /jobs\.jobvite\.com/i],
  ["pinpoint", /\.pinpointhq\.com/i],
  ["wellfound", /wellfound\.com\/company\/[^"']+\/jobs|angel\.co\/company/i],
  ["yc-workatastartup", /ycombinator\.com\/companies\/[^"']+\/jobs|workatastartup\.com/i],
  ["notion", /\.notion\.site|notion\.so\//i],
  ["comeet", /comeet\.(co|com)\/jobs/i],
  ["homerun", /\.homerun\.co/i],
  ["paylocity", /recruiting\.paylocity\.com/i],
  ["adp", /workforcenow\.adp\.com|myjobs\.adp\.com/i],
  ["ukg", /ultipro\.com|ukg\.net/i],
  ["oracle-taleo", /taleo\.net|oraclecloud\.com\/hcmUI/i],
  ["successfactors", /successfactors\.(com|eu)|jobs\.sap\.com/i],
  ["eightfold", /eightfold\.ai\/careers/i],
  ["trakstar", /\.hire\.trakstar\.com|recruiterbox/i],
  ["polymer", /jobs\.polymer\.co/i],
  ["welcome-to-the-jungle", /welcometothejungle\.com/i],
  ["join", /join\.com\/companies/i],
  ["linkedin-only", /linkedin\.com\/company\/[^"']+\/jobs/i],
];

type Company = { name: string; domain: string; careersUrl: string; openJobCount: number; providers?: string[]; latestFundingDate: string | null };

const UA = "OH-SHI/1.0 coverage audit (https://ohshi.work/about)";

async function getText(url: string) {
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  return { status: response.status, finalUrl: response.url, html: response.ok ? (await response.text()).slice(0, 1_500_000) : "" };
}

function hostOf(url: string) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ""; }
}

function classifyHtml(html: string, baseUrl: string) {
  const supported = detectAtsCandidatesFromHtml(html, baseUrl).map((item) => item.provider);
  if (supported.length) return { kind: "supported-ats" as const, provider: supported[0] };
  for (const [name, pattern] of UNSUPPORTED) if (pattern.test(html) || pattern.test(baseUrl)) return { kind: "unsupported-ats" as const, provider: name };
  if (/"@type"\s*:\s*"JobPosting"/i.test(html)) return { kind: "jsonld" as const, provider: "schema.org JobPosting" };
  if (/(open (roles|positions)|job openings|we'?re hiring|join (our|the) team|current openings|apply now)/i.test(html)) return { kind: "custom-html" as const, provider: "custom page" };
  return { kind: "no-jobs-seen" as const, provider: "nothing found" };
}

/**
 * AUDIT_MODE=yc-sample: where do startups outside our list host their jobs?
 * Samples recent, active, hiring YC companies (yc-oss, open licence) and
 * classifies each careers page. This is the population discovery draws from.
 */
async function ycSample(size: number) {
  const all = await fetch("https://yc-oss.github.io/api/companies/all.json").then((response) => response.json()) as Array<{ name: string; website?: string; status?: string; batch?: string; isHiring?: boolean; regions?: string[] }>;
  const pool = all.filter((company) => (company.status || "").toLowerCase() === "active" && company.website &&
    Number(String(company.batch || "").match(/(\d{2})$/)?.[1]) >= 22 &&
    (company.regions || []).some((region) => /united states|america|canada|remote/i.test(region)));
  const hiring = pool.filter((company) => company.isHiring);
  let seed = 12_345;
  const pick = [...(hiring.length >= size ? hiring : pool)].sort(() => { seed = (seed * 1_103_515_245 + 12_345) >>> 0; return (seed % 3) - 1; }).slice(0, size);
  console.log(`yc pool: ${pool.length} active US/CA since 2022, ${hiring.length} flagged hiring; sampled ${pick.length}`);
  const counts = new Map<string, number>();
  const lines: string[] = [];
  for (const company of pick) {
    const root = company.website!.replace(/\/+$/, "");
    let result = { kind: "unreachable", provider: "-" };
    for (const target of [root, `${root}/careers`, `${root}/jobs`]) {
      try {
        const page = await getText(target);
        if (!page.html) continue;
        const found = classifyHtml(page.html, page.finalUrl || target);
        if (found.kind !== "no-jobs-seen" || result.kind === "unreachable") result = found;
        if (found.kind === "supported-ats" || found.kind === "unsupported-ats") break;
      } catch { /* next */ }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const key = `${result.kind}:${result.provider}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    lines.push(`${key} | ${company.name} | ${root}`);
  }
  console.log("\n===== yc sample by board =====");
  for (const [key, count] of [...counts.entries()].sort((a, b) => b[1] - a[1])) console.log(`${key}: ${count} (${((count / pick.length) * 100).toFixed(1)}%)`);
  console.log("\n===== yc sample detail =====");
  console.log(lines.join("\n"));
}

async function main() {
  if (process.env.AUDIT_MODE === "yc-sample") return ycSample(Number(process.env.AUDIT_SIZE) || 300);
  const base = (process.env.OH_SHI_BASE_URL || "").replace(/\/+$/, "");
  if (!base) throw new Error("OH_SHI_BASE_URL is required");
  const [companiesPayload, coverage] = await Promise.all([
    fetch(`${base}/api/v1/companies`).then((response) => response.json()) as Promise<{ data: Company[] }>,
    fetch(`${base}/api/v1/coverage`).then((response) => response.json()).catch(() => null),
  ]);
  const companies = companiesPayload.data;
  console.log(`companies: ${companies.length}`);
  if (coverage) console.log(`coverage endpoint: ${JSON.stringify(coverage).slice(0, 4000)}`);

  const rows: Array<{ company: Company; kind: string; provider: string; note: string }> = [];
  for (const company of companies) {
    const providers = (company.providers || []).filter(Boolean);
    const careersHost = hostOf(company.careersUrl);
    const fromUrl = company.careersUrl ? detectAtsCandidatesFromLinks([company.careersUrl]).map((item) => item.provider) : [];
    if (!providers.length && fromUrl.length) providers.push(...fromUrl);
    if (providers.some((provider) => SUPPORTED.has(provider))) {
      rows.push({ company, kind: "tracked", provider: providers.join("+"), note: "" });
      continue;
    }
    // Not on a supported board yet: look at the careers URL, else the homepage and /careers.
    const targets = company.careersUrl ? [company.careersUrl] : [`https://${company.domain}/careers`, `https://${company.domain}/`];
    let result: { kind: string; provider: string } = { kind: "unreachable", provider: "-" };
    let note = careersHost || "no careers URL";
    for (const target of targets) {
      try {
        const page = await getText(target);
        if (!page.html) { note = `${target} -> HTTP ${page.status}`; continue; }
        result = classifyHtml(page.html, page.finalUrl || target);
        note = `${target}${page.finalUrl && page.finalUrl !== target ? ` -> ${page.finalUrl}` : ""}`;
        if (result.kind !== "no-jobs-seen") break;
      } catch (error) {
        note = `${target}: ${(error as Error).message.slice(0, 60)}`;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    rows.push({ company, ...result, note });
  }

  const tally = (key: (row: typeof rows[number]) => string) => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  };
  console.log("\n===== by kind =====");
  for (const [kind, count] of tally((row) => row.kind)) console.log(`${kind}: ${count} (${((count / rows.length) * 100).toFixed(1)}%)`);
  console.log("\n===== by provider =====");
  for (const [provider, count] of tally((row) => `${row.kind}:${row.provider}`)) console.log(`${provider}: ${count}`);
  console.log("\n===== tracked companies with 0 open jobs =====");
  console.log(rows.filter((row) => row.kind === "tracked" && !row.company.openJobCount).length);
  console.log("\n===== untracked detail =====");
  for (const row of rows.filter((item) => item.kind !== "tracked")) {
    console.log(`${row.kind} | ${row.provider} | ${row.company.name} (${row.company.domain}) | ${row.note}`);
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
