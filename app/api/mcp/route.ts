import { env } from "cloudflare:workers";
import { getChangesForCompany, getCompanyById, getCompanyBySlug, getCoverageMetrics, getJobById, getJobListingDates, getJobsForCompany } from "@/lib/data";
import { deriveDiscoveryStatus, getLastRefreshRun, getTestCanary, listPublicBoards } from "@/lib/pipeline-status";
import { CANARY_BOARDS } from "@/lib/refresh-alarms";
import { CHECK_TIERS } from "@/lib/refresh-schedule";
import { answerJobSearch } from "@/lib/agent-answer";
import { pastH1b } from "@/lib/h1b";
import { readChangeFeed } from "@/lib/change-feed";
import { compactJob, handleMcpHttp, jobHistory, radarTools } from "@/lib/radar/mcp";
import { listRecentRaises, listTrackers, readTracker, recentXSignals } from "@/lib/radar/store";

export const dynamic = "force-dynamic";

function tools() {
  const db = env.DB;
  return radarTools({
    searchJobs: answerJobSearch,
    async getJob(id) {
      const job = await getJobById(id);
      if (!job) return { found: false, id };
      const domain = job.company?.domain;
      const [h1b, dates, events] = await Promise.all([
        domain ? pastH1b(db, [domain]) : null,
        getJobListingDates(job),
        db.prepare("SELECT change_type AS type, occurred_at AS at, description AS what FROM changes WHERE entity_id=? ORDER BY occurred_at DESC LIMIT 20")
          .bind(job.id).all<{ type: string; at: string; what: string }>(),
      ]);
      return { found: true, ...compactJob(job), ...(h1b ? { company_past_h1b: h1b(domain!) } : {}), status: job.status, last_verified_at: job.lastVerifiedAt, history: jobHistory({ job, dates, events: events.results }), skills_named: job.skills, summary: job.summary };
    },
    async getCompany(key) {
      const normalized = key.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      let company = await getCompanyBySlug(normalized) || await getCompanyById(normalized);
      if (!company && normalized.includes(".")) {
        const row = await db.prepare("SELECT slug FROM companies WHERE domain=? LIMIT 1").bind(normalized).first<{ slug: string }>();
        if (row) company = await getCompanyBySlug(row.slug);
      }
      if (!company) return { found: false, company: normalized };
      const [jobs, changes, tracker, h1b, raises] = await Promise.all([
        getJobsForCompany(company.id),
        getChangesForCompany(company.id),
        readTracker(db, company.domain),
        pastH1b(db, [company.domain]),
        db.prepare("SELECT round_type AS roundType, amount_usd AS amountUsd, announced_on AS announcedOn, evidence_json AS evidence FROM raises WHERE company_domain=? ORDER BY announced_on DESC LIMIT 3").bind(company.domain).all(),
      ]);
      return { found: true, company, ...(h1b ? { company_past_h1b: h1b(company.domain) } : {}), open_jobs: jobs.filter((job) => job.status === "verified_open").slice(0, 50).map((job) => compactJob({ ...job, company })), recent_changes: changes.slice(0, 20), raises: raises.results, tracker };
    },
    listRaises: (days, limit) => listRecentRaises(db, { days, limit, offset: 0 }),
    listChanges: (params) => readChangeFeed(params),
    async getTrackers({ company, view, limit }) {
      if (company) return readTracker(db, company.toLowerCase().replace(/^www\./, ""));
      return listTrackers(db, { view, limit, offset: 0 });
    },
    listXSignals: ({ company, limit }) => recentXSignals(db, { companyDomain: company, limit }),
    getCoverage: () => getCoverageMetrics(),
    async listBoards({ company }) {
      const all = await listPublicBoards(db);
      const boards = company ? all.filter((board) => board.companyId === company) : all;
      return {
        total: boards.length,
        ...(company ? { discoveryStatus: deriveDiscoveryStatus(boards) } : {}),
        boards: boards.slice(0, 200),
      };
    },
    async getPipelineHealth() {
      const now = new Date().toISOString();
      return {
        lastRun: await getLastRefreshRun(db),
        canaries: CANARY_BOARDS,
        testCanary: await getTestCanary(db, now),
        checkTierHours: CHECK_TIERS,
        closeAfterCleanMisses: 2,
      };
    },
  });
}

export function POST(request: Request) {
  return handleMcpHttp(request, tools());
}

export function GET(request: Request) {
  return handleMcpHttp(request, tools());
}
