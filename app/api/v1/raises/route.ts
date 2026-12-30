import { env } from "cloudflare:workers";
import { apiEnvelope } from "@/lib/data";
import { conditionalJsonResponse } from "@/lib/conditional-cache";
import { listRecentRaises } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days")) || 30));
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
  const offset = Math.min(100_000, Math.max(0, Number(url.searchParams.get("offset")) || 0));
  const quiet = url.searchParams.get("quiet") === "1";
  const raises = await listRecentRaises(env.DB, { days, limit, offset, quiet });
  const payload = apiEnvelope({
    classification: "funding_signal",
    inclusion_rule: `US and Canada raises announced in the last ${days} days, newest first. round_inferred=true means the round was estimated from the amount (Form D). check = when we last looked for open jobs at the company and what we found; null means not checked yet. quiet=true means that we know the raise only from an SEC filing and the company has open jobs: we found no news story, but one can exist; quiet=1 lists only these. likely_next_roles = types of role that the company will most probably post in 30 days, an estimate; null means no forecast.`,
    raises,
    next_offset: raises.length === limit ? offset + limit : null,
  });
  return conditionalJsonResponse(request, payload, {
    cacheControl: "public, max-age=300, s-maxage=900",
    validator: JSON.stringify(raises),
  });
}
