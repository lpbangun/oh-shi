import { env } from "cloudflare:workers";
import { apiEnvelope } from "@/lib/data";
import { conditionalJsonResponse } from "@/lib/conditional-cache";
import { listTrackers, readTracker, recentXSignals } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const company = url.searchParams.get("company")?.toLowerCase().replace(/^www\./, "") || "";
  const cache = { cacheControl: "public, max-age=300, s-maxage=900" };
  if (company) {
    const [tracker, signals] = await Promise.all([
      readTracker(env.DB, company),
      recentXSignals(env.DB, { companyDomain: company, limit: 10 }),
    ]);
    const payload = apiEnvelope({ company, tracker, x_signals: signals });
    return conditionalJsonResponse(request, payload, { ...cache, validator: JSON.stringify({ tracker, signals }) });
  }
  const view = url.searchParams.get("view") === "ghost" ? "ghost" : "expected";
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const offset = Math.min(100_000, Math.max(0, Number(url.searchParams.get("offset")) || 0));
  const trackers = await listTrackers(env.DB, { view, limit, offset });
  const payload = apiEnvelope({
    view,
    inclusion_rule: view === "expected"
      ? "Companies that raised recently and have not posted yet, soonest likely posting first. Windows are estimates with their basis and sample size."
      : "Companies with at least 3 open roles, most stale-looking first. Scores are posting-health metrics with receipts, not accusations.",
    trackers,
    next_offset: trackers.length === limit ? offset + limit : null,
  });
  return conditionalJsonResponse(request, payload, { ...cache, validator: JSON.stringify(trackers) });
}
