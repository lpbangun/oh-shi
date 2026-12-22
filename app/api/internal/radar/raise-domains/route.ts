import { env } from "cloudflare:workers";
import { ingestDenied } from "@/lib/radar/auth";
import { attachRaiseDomains, type RaiseDomainInput } from "@/lib/radar/store";
import { evidenceTerms } from "@/lib/radar/domain-resolve";
import { buildStartupDomainPilot, type StartupDomainEvidenceInput } from "@/lib/domain-registry";
import { persistStartupDomainPilot } from "@/lib/data";

export const dynamic = "force-dynamic";

const DOMAIN = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const MAX_RECORDS = 100;

type Incoming = {
  raiseId?: unknown; companyName?: unknown; domain?: unknown; websiteUrl?: unknown;
  sourceKind?: unknown; evidenceUrl?: unknown; announcedOn?: unknown;
  /** The runner verified this domain's homepage names the company (switch RADAR_HOMEPAGE_EVIDENCE). */
  homepageEvidence?: unknown;
};

const https = (value: unknown) => {
  try { return typeof value === "string" && new URL(value).protocol === "https:" ? value : null; } catch { return null; }
};

/**
 * Radar runner write path for domains the free resolver verified on a raise
 * with none. Saves the domain on the raise, records registry evidence (so
 * discovery is allowed to probe it) and queues it for board discovery.
 */
export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  let body: { run_key?: string; records?: Incoming[] };
  try { body = await request.json(); } catch { return Response.json({ error: "Body must be valid JSON." }, { status: 400, headers }); }
  if (!/^[A-Za-z0-9:._-]{8,120}$/.test(body.run_key || "")) return Response.json({ error: "run_key is required." }, { status: 400, headers });
  const records = Array.isArray(body.records) ? body.records : [];
  if (!records.length || records.length > MAX_RECORDS) return Response.json({ error: `Provide 1 to ${MAX_RECORDS} records.` }, { status: 400, headers });

  const rows: RaiseDomainInput[] = [];
  const evidence: StartupDomainEvidenceInput[] = [];
  const errors: Array<{ index: number; field: string }> = [];
  const observedAt = new Date().toISOString();
  records.forEach((record, index) => {
    const raiseId = typeof record.raiseId === "string" ? record.raiseId.trim() : "";
    const companyName = typeof record.companyName === "string" ? record.companyName.trim().slice(0, 200) : "";
    const domain = typeof record.domain === "string" ? record.domain.trim().toLowerCase() : "";
    const websiteUrl = https(record.websiteUrl);
    const evidenceUrl = https(record.evidenceUrl);
    const sourceKind = typeof record.sourceKind === "string" ? record.sourceKind : "";
    if (!raiseId || raiseId.length > 200) return errors.push({ index, field: "raiseId" });
    if (!companyName) return errors.push({ index, field: "companyName" });
    if (!DOMAIN.test(domain)) return errors.push({ index, field: "domain" });
    if (!websiteUrl || new URL(websiteUrl).hostname.replace(/^www\./, "") !== domain && !new URL(websiteUrl).hostname.endsWith(`.${domain}`)) return errors.push({ index, field: "websiteUrl" });
    if (!evidenceUrl) return errors.push({ index, field: "evidenceUrl" });
    const terms = evidenceTerms(sourceKind, evidenceUrl);
    // A news raise whose source carries no reuse terms can still enter board
    // discovery when the company's own homepage confirms the name and domain.
    // This is discovery evidence only: the raise keeps its own source label.
    const homepage = !terms && record.homepageEvidence === true;
    rows.push({ raiseId, companyName, domain, websiteUrl, queue: Boolean(terms) || homepage,
      note: homepage
        ? "Queued from a funding news raise; the company's own homepage confirms the name and domain."
        : `Queued from a ${sourceKind === "form_d" ? "SEC Form D" : "funding news"} raise; domain verified on the company homepage.` });
    if (terms) {
      evidence.push({
        companyName, websiteUrl, sourceId: `radar-raise:${raiseId}`.slice(0, 200), sourceKind: "radar-raise",
        sourceClassification: sourceKind === "form_d" ? "sec_form_d_filing" : "recent_funding_announcement",
        evidenceUrl, permissionStatus: "permitted", sourceTermsUrl: terms, observedAt,
        activityState: "unknown", reviewStatus: "pending",
      });
    } else if (homepage) {
      evidence.push({
        companyName, websiteUrl, sourceId: `radar-homepage:${raiseId}`.slice(0, 200), sourceKind: "radar-raise",
        sourceClassification: "company_homepage", evidenceUrl: websiteUrl, permissionStatus: "permitted",
        sourceTermsUrl: websiteUrl, observedAt, activityState: "unknown", reviewStatus: "pending",
      });
    }
    return undefined;
  });
  if (errors.length) return Response.json({ error: "Invalid records; nothing written.", errors }, { status: 400, headers });

  // Registry evidence first: discovery only probes domains with permitted evidence.
  let registered = 0;
  const registryErrors: string[] = [];
  if (evidence.length) {
    try {
      const pilot = buildStartupDomainPilot(evidence, evidence.length);
      await persistStartupDomainPilot(pilot.entries);
      registered = pilot.entries.length;
    } catch {
      // One identity conflict (alias owned elsewhere) must not drop the batch.
      for (const item of evidence) {
        try {
          const pilot = buildStartupDomainPilot([item], 1);
          await persistStartupDomainPilot(pilot.entries);
          registered += pilot.entries.length;
        } catch (error) {
          registryErrors.push(`${item.websiteUrl}: ${(error as Error).message.slice(0, 120)}`);
        }
      }
    }
  }
  const failedHosts = new Set(registryErrors.map((line) => new URL(line.split(": ")[0]).hostname.replace(/^www\./, "")));
  const result = await attachRaiseDomains(env.DB, rows.map((row) => ({ ...row, queue: row.queue && !failedHosts.has(row.domain) })));
  return Response.json({ received: rows.length, registered, ...result, registry_errors: registryErrors.slice(0, 20), jobs_mutated: 0 }, { status: 202, headers });
}
