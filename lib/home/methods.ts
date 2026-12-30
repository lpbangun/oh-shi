import { cache } from "react";
import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { NEXT_ROLE_PARAMS } from "@/lib/radar/next-roles-params";
import { ensureRadarSchema, latestNextRoleScores } from "@/lib/radar/store";

/**
 * Live numbers for /how-it-works. Aggregates only: nothing here reads error
 * text, tokens or operator state, so the page cannot leak them.
 */
export type MethodsData = {
  asOf: string;
  openRoles: number;
  companiesHiring: number;
  topFiveRoles: number;
  withPay: number;
  inferredOnSite: number;
  noArrangement: number;
  otherFamily: number;
  noPublishDate: number;
  boards: number;
  boardsRead24h: number;
  boardsFailing: number;
  lastRead: string | null;
  providers: Array<{ provider: string; boards: number; roles: number }>;
  companies: number;
  companiesWithStage: number;
  domains: number;
};

export type RaiseMethodsData = {
  last30: number;
  last90: number;
  news90: number;
  filings90: number;
  posts90: number;
  confirmed90: number;
  estimatedRound90: number;
  unknownCountry90: number;
  withJobs90: number;
};

type Counts<T> = { [K in keyof T]: number | null };

const ACTIVE = "enabled = 1 AND discovery_status = 'active'";
const n = (value: unknown) => Number(value || 0);

async function load(): Promise<MethodsData> {
  await ensureDatabase();
  const db = env.DB;
  const now = new Date();
  const dayAgo = new Date(now.valueOf() - 86_400_000).toISOString();
  const [jobs, top, boards, providers, companies, domains] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS openRoles, COUNT(DISTINCT company_id) AS companiesHiring,
        SUM(CASE WHEN COALESCE(compensation, '') NOT IN ('', 'See posting') THEN 1 ELSE 0 END) AS withPay,
        SUM(CASE WHEN remote_status = 'On-site (inferred)' THEN 1 ELSE 0 END) AS inferredOnSite,
        SUM(CASE WHEN COALESCE(remote_status, '') IN ('', 'See posting') THEN 1 ELSE 0 END) AS noArrangement,
        SUM(CASE WHEN role_family = 'Other' THEN 1 ELSE 0 END) AS otherFamily,
        SUM(CASE WHEN COALESCE(published_at, '') = '' THEN 1 ELSE 0 END) AS noPublishDate
      FROM jobs WHERE status = 'verified_open'`)
      .first<Counts<Pick<MethodsData, "openRoles" | "companiesHiring" | "withPay" | "inferredOnSite" | "noArrangement" | "otherFamily" | "noPublishDate">>>(),
    db.prepare(`SELECT SUM(roles) AS roles FROM (SELECT COUNT(*) AS roles FROM jobs
      WHERE status = 'verified_open' GROUP BY company_id ORDER BY roles DESC LIMIT 5)`).first<{ roles: number | null }>(),
    db.prepare(`SELECT COUNT(*) AS boards,
        SUM(CASE WHEN last_successful_at >= ? THEN 1 ELSE 0 END) AS read24h,
        SUM(CASE WHEN consecutive_failures > 0 THEN 1 ELSE 0 END) AS failing,
        MAX(last_successful_at) AS lastRead
      FROM company_sources WHERE ${ACTIVE}`).bind(dayAgo)
      .first<{ boards: number; read24h: number | null; failing: number | null; lastRead: string | null }>(),
    db.prepare(`SELECT s.provider, COUNT(*) AS boards, SUM(COALESCE(j.roles, 0)) AS roles
      FROM company_sources s
      LEFT JOIN (SELECT source_id, COUNT(*) AS roles FROM jobs WHERE status = 'verified_open' GROUP BY source_id) j
        ON j.source_id = s.id
      WHERE s.enabled = 1 AND s.discovery_status = 'active'
      GROUP BY s.provider ORDER BY roles DESC, boards DESC`).all<{ provider: string; boards: number; roles: number }>(),
    db.prepare(`SELECT COUNT(*) AS companies,
        SUM(CASE WHEN COALESCE(stage, '') NOT IN ('', 'Not published') THEN 1 ELSE 0 END) AS withStage
      FROM companies`).first<{ companies: number; withStage: number | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM startup_domains").first<{ n: number }>(),
  ]);
  return {
    asOf: now.toISOString(),
    openRoles: n(jobs?.openRoles),
    companiesHiring: n(jobs?.companiesHiring),
    topFiveRoles: n(top?.roles),
    withPay: n(jobs?.withPay),
    inferredOnSite: n(jobs?.inferredOnSite),
    noArrangement: n(jobs?.noArrangement),
    otherFamily: n(jobs?.otherFamily),
    noPublishDate: n(jobs?.noPublishDate),
    boards: n(boards?.boards),
    boardsRead24h: n(boards?.read24h),
    boardsFailing: n(boards?.failing),
    lastRead: boards?.lastRead ?? null,
    providers: providers.results.map((row) => ({ provider: row.provider, boards: n(row.boards), roles: n(row.roles) })),
    companies: n(companies?.companies),
    companiesWithStage: n(companies?.withStage),
    domains: n(domains?.n),
  };
}

/** Same inclusion rule as /raises: US, Canada, or country not stated. */
async function loadRaises(): Promise<RaiseMethodsData> {
  await ensureDatabase();
  await ensureRadarSchema(env.DB);
  const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const row = await env.DB.prepare(`SELECT COUNT(*) AS last90,
      SUM(CASE WHEN r.announced_on >= ? THEN 1 ELSE 0 END) AS last30,
      SUM(CASE WHEN r.source_kind = 'news' THEN 1 ELSE 0 END) AS news90,
      SUM(CASE WHEN r.source_kind = 'form_d' THEN 1 ELSE 0 END) AS filings90,
      SUM(CASE WHEN r.source_kind = 'x' THEN 1 ELSE 0 END) AS posts90,
      SUM(CASE WHEN r.confirm_status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed90,
      SUM(CASE WHEN r.round_inferred = 1 THEN 1 ELSE 0 END) AS estimatedRound90,
      SUM(CASE WHEN r.country IS NULL THEN 1 ELSE 0 END) AS unknownCountry90,
      SUM(CASE WHEN r.company_domain IN (SELECT c.domain FROM companies c
        WHERE EXISTS (SELECT 1 FROM jobs j WHERE j.company_id = c.id AND j.status = 'verified_open'))
        THEN 1 ELSE 0 END) AS withJobs90
    FROM raises r WHERE r.announced_on >= ? AND (r.country IS NULL OR r.country IN ('US','CA'))`)
    .bind(since(30), since(90)).first<Counts<RaiseMethodsData>>();
  return {
    last30: n(row?.last30), last90: n(row?.last90), news90: n(row?.news90), filings90: n(row?.filings90), posts90: n(row?.posts90),
    confirmed90: n(row?.confirmed90), estimatedRound90: n(row?.estimatedRound90),
    unknownCountry90: n(row?.unknownCountry90), withJobs90: n(row?.withJobs90),
  };
}

export const getMethodsData = cache(load);
export const getRaiseMethodsData = cache(loadRaises);

/** Newest score of the forecast that the site shows now, from the longest check that has a result. */
export const getNextRoleScore = cache(async () => {
  await ensureDatabase();
  const rows = await latestNextRoleScores(env.DB);
  return rows.find((row) => row.modelVersion === NEXT_ROLE_PARAMS.version && row.score.posted > 0) || null;
});
