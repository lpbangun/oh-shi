import { env } from "cloudflare:workers";
import { ingestDenied } from "@/lib/radar/auth";
import {
  CONTEXT_PAGE_LIMIT, contextCompanies, contextCompanyRaises, contextHeadcount, contextJobEvents, contextJobs,
  contextLinkedInDomains, contextLinkedInPostings, contextNextRoleForecasts, contextRaises,
} from "@/lib/radar/context";
import { companiesWithoutField } from "@/lib/company-fields";
import { contextRaiseChecks } from "@/lib/radar/raise-checks";
import { lastTimerRuns } from "@/lib/pipeline-status";
import { freeCheckHistory, monthSpend } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const url = new URL(request.url);
  const part = url.searchParams.get("part") || "";
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const limit = Math.min(CONTEXT_PAGE_LIMIT, Math.max(1, Number(url.searchParams.get("limit")) || CONTEXT_PAGE_LIMIT));
  const db = env.DB;
  const readers: Record<string, () => Promise<unknown[]>> = {
    companies: () => contextCompanies(db, offset, limit),
    jobs: () => contextJobs(db, offset, limit),
    "job-events": () => contextJobEvents(db, offset, limit),
    raises: () => contextRaises(db, offset, limit),
    "raise-checks": () => contextRaiseChecks(db, offset, limit),
    "company-raises": () => contextCompanyRaises(db, offset, limit),
    headcount: () => contextHeadcount(db, offset, limit),
    linkedin: () => contextLinkedInDomains(db),
    "next-role-forecasts": () => contextNextRoleForecasts(db, offset, limit),
    "linkedin-postings": () => contextLinkedInPostings(db, offset, limit),
  };
  const headers = { "Cache-Control": "no-store" };
  if (part === "free-check") return Response.json({ part, rows: await freeCheckHistory(db) }, { headers });
  if (part === "spend") return Response.json(await monthSpend(db), { headers });
  if (part === "timer") return Response.json(await lastTimerRuns(db), { headers });
  if (part === "company-fields") return Response.json({ part, rows: await companiesWithoutField(db, Math.min(limit, 100)) }, { headers });
  const reader = readers[part];
  if (!reader) return Response.json({ error: "Unknown part." }, { status: 400, headers });
  const rows = await reader();
  return Response.json({ part, offset, rows, next_offset: rows.length === limit ? offset + limit : null }, { headers });
}
