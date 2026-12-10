import { env } from "cloudflare:workers";
import { getChangesForCompany, getCompanyById, getCompanyBySlug, getJobsForCompany, searchJobs } from "@/lib/data";
import { parseJobSearch } from "@/lib/job-search";
import { readChangeFeed } from "@/lib/change-feed";
import { handleMcpHttp, radarTools } from "@/lib/radar/mcp";
import { listRecentRaises, listTrackers, readTracker, recentXSignals } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

function tools() {
  const db = env.DB;
  return radarTools({
    async searchJobs(params) {
      const result = await searchJobs(parseJobSearch(params, { defaultLimit: 20, allowOffset: true }));
      return { total: result.total, jobs: result.jobs };
    },
    async getCompany(key) {
      const normalized = key.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      let company = await getCompanyBySlug(normalized) || await getCompanyById(normalized);
      if (!company && normalized.includes(".")) {
        const row = await db.prepare("SELECT slug FROM companies WHERE domain=? LIMIT 1").bind(normalized).first<{ slug: string }>();
        if (row) company = await getCompanyBySlug(row.slug);
      }
      if (!company) return { found: false, company: normalized };
      const [jobs, changes, tracker, raises] = await Promise.all([
        getJobsForCompany(company.id),
        getChangesForCompany(company.id),
        readTracker(db, company.domain),
        db.prepare("SELECT round_type AS roundType, amount_usd AS amountUsd, announced_on AS announcedOn, evidence_json AS evidence FROM raises WHERE company_domain=? ORDER BY announced_on DESC LIMIT 3").bind(company.domain).all(),
      ]);
      return { found: true, company, open_jobs: jobs.filter((job) => job.status === "verified_open").slice(0, 50), recent_changes: changes.slice(0, 20), raises: raises.results, tracker };
    },
    listRaises: (days, limit) => listRecentRaises(db, { days, limit, offset: 0 }),
    listChanges: (params) => readChangeFeed(params),
    async getTrackers({ company, view, limit }) {
      if (company) return readTracker(db, company.toLowerCase().replace(/^www\./, ""));
      return listTrackers(db, { view, limit, offset: 0 });
    },
    listXSignals: ({ company, limit }) => recentXSignals(db, { companyDomain: company, limit }),
  });
}

export function POST(request: Request) {
  return handleMcpHttp(request, tools());
}

export function GET(request: Request) {
  return handleMcpHttp(request, tools());
}
