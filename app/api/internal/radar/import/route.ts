import { env } from "cloudflare:workers";
import { expirePosts } from "@/lib/people/store";
import { ingestDenied } from "@/lib/radar/auth";
import { IMPORT_BATCH_LIMIT, IMPORT_KINDS, validateRaise, type ImportKind } from "@/lib/radar/import";
import {
  persistConfirmations, persistFreeCheckLedger, persistHeadcount, persistLinkedInPostings, persistNextRoleForecasts, persistNextRoleScores, persistProfiles, persistRaises,
  persistTrackers, persistXPosts, recordSpend,
} from "@/lib/radar/store";
import type { FrozenForecast, ModelScore } from "@/lib/radar/next-roles";
import type { RaiseRecord } from "@/lib/radar/raises";
import { saveCompanyFields, validateCompanyField, type CompanyField } from "@/lib/company-fields";
import { validateCompanyFunding, type CompanyFundingRecord } from "@/lib/radar/funding-stage";
import { persistCompanyFunding } from "@/lib/funding-store";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const runtime = env as typeof env & { INGEST_TOKEN?: string };
  const denied = ingestDenied(request, runtime.INGEST_TOKEN);
  if (denied) return denied;
  const headers = { "Cache-Control": "no-store" };
  let body: { kind?: string; run_key?: string; records?: unknown[] };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Body must be valid JSON." }, { status: 400, headers });
  }
  const kind = body.kind as ImportKind;
  const records = Array.isArray(body.records) ? body.records : [];
  if (!IMPORT_KINDS.includes(kind)) return Response.json({ error: "Unknown kind." }, { status: 400, headers });
  if (!/^[A-Za-z0-9:._-]{8,120}$/.test(body.run_key || "")) {
    return Response.json({ error: "run_key is required." }, { status: 400, headers });
  }
  if (records.length > IMPORT_BATCH_LIMIT) {
    return Response.json({ error: `At most ${IMPORT_BATCH_LIMIT} records per batch.` }, { status: 400, headers });
  }
  const db = env.DB;
  let stored = 0;
  if (kind === "raises") {
    const parsed: RaiseRecord[] = [];
    const errors: Array<{ index: number; field: string }> = [];
    records.forEach((record, index) => {
      const result = validateRaise(record);
      if (typeof result === "string") errors.push({ index, field: result });
      else parsed.push(result);
    });
    if (errors.length) return Response.json({ error: "Invalid raises; nothing written.", errors }, { status: 400, headers });
    stored = (await persistRaises(db, parsed)).stored;
  } else if (kind === "company_funding") {
    const parsed = records.map(validateCompanyFunding);
    const errors = parsed.flatMap((result, index) => typeof result === "string" ? [{ index, field: result }] : []);
    if (errors.length) return Response.json({ error: "Invalid company funding; nothing written.", errors }, { status: 400, headers });
    stored = await persistCompanyFunding(db, parsed as CompanyFundingRecord[]);
  } else if (kind === "company_fields") {
    const parsed = records.map(validateCompanyField);
    const errors = parsed.flatMap((result, index) => typeof result === "string" ? [{ index, field: result }] : []);
    if (errors.length) return Response.json({ error: "Invalid company fields; nothing written.", errors }, { status: 400, headers });
    stored = await saveCompanyFields(db, parsed as CompanyField[]);
  } else if (kind === "x_posts") {
    stored = await persistXPosts(db, records as Parameters<typeof persistXPosts>[1]);
    await expirePosts(db);
  } else if (kind === "linkedin") {
    stored = await persistLinkedInPostings(db, records as Parameters<typeof persistLinkedInPostings>[1]);
  } else if (kind === "headcount") {
    stored = await persistHeadcount(db, records as Parameters<typeof persistHeadcount>[1]);
  } else if (kind === "profiles") {
    stored = await persistProfiles(db, records as Parameters<typeof persistProfiles>[1]);
  } else if (kind === "trackers") {
    stored = await persistTrackers(db, records as Parameters<typeof persistTrackers>[1]);
  } else if (kind === "next_role_forecasts") {
    stored = await persistNextRoleForecasts(db, (records as FrozenForecast[]).filter((row) =>
      typeof row?.companyDomain === "string" && Number.isFinite(Date.parse(row.frozenAt)) && typeof row.modelVersion === "string" && Array.isArray(row.roles)));
  } else if (kind === "next_role_scores") {
    stored = await persistNextRoleScores(db, (records as ModelScore[]).filter((row) =>
      typeof row?.modelVersion === "string" && Number.isInteger(row.score?.days) && Number.isInteger(row.score?.companies)));
  } else if (kind === "confirmations") {
    stored = await persistConfirmations(db, (records as Parameters<typeof persistConfirmations>[1]).filter((row) =>
      typeof row?.id === "string" && ["confirmed", "conflicting", "not_found"].includes(row.confirmStatus) && /^(free:(sec|news|site|none)|aviato)$/.test(row.confirmedBy) &&
      /^\d{4}-\d{2}-\d{2}$/.test(row.confirmedAt) && (row.evidenceUrl == null || /^https:\/\//.test(row.evidenceUrl))));
  } else if (kind === "free_check_ledger") {
    stored = await persistFreeCheckLedger(db, body.run_key!, new Date().toISOString().slice(0, 10), (records as Parameters<typeof persistFreeCheckLedger>[3]).filter((row) =>
      typeof row?.method === "string" && /^[a-z:]{3,40}$/.test(row.method) && [row.attempts, row.answered, row.blocked, row.errors].every((value) => Number.isInteger(value) && value >= 0)));
  } else if (kind === "spend") {
    stored = await recordSpend(db, body.run_key!, records as Parameters<typeof recordSpend>[2]);
  }
  return Response.json({ kind, stored, jobs_mutated: 0 }, { status: 202, headers });
}
