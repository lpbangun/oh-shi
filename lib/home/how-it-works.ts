import { cache } from "react";
import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { ensureRadarSchema } from "@/lib/radar/store";
import { formatAmount, roundLabel, sourceLabel } from "@/lib/raises-view";

export type HowExample = {
  domain: string;
  fromRaise: boolean;
  source: string;
  amount: string;
  round: string;
  announced: string | null;
  boardLabel: string;
  openRoles: number;
  roleTitle: string | null;
  roleFirstListed: string | null;
  checkedAt: string | null;
};
export type HowItWorksData = {
  domains: number;
  boards: number;
  companies: number;
  openRoles: number;
  addedLast24h: number;
  example: HowExample | null;
};

type ExampleRow = {
  companyId: string; domain: string; careersUrl: string; provider: string;
  roundType: string | null; amountUsd: number | null; announcedOn: string | null; sourceKind: string | null;
};

const ACTIVE_BOARD = "s.enabled = 1 AND s.discovery_status = 'active'";
const HAS_OPEN = "EXISTS (SELECT 1 FROM jobs j WHERE j.company_id = c.id AND j.status = 'verified_open')";

export function boardLabel(careersUrl: string) {
  try {
    const url = new URL(careersUrl);
    return `${url.host}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return careersUrl;
  }
}

async function load(): Promise<HowItWorksData> {
  await ensureDatabase();
  const db = env.DB;
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const [counts, domains, boards] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS openRoles, COUNT(DISTINCT company_id) AS companies,
      SUM(CASE WHEN first_seen_at >= ? THEN 1 ELSE 0 END) AS added
      FROM jobs WHERE status = 'verified_open'`).bind(dayAgo).first<{ openRoles: number; companies: number; added: number | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM startup_domains").first<{ n: number }>(),
    db.prepare(`SELECT COUNT(DISTINCT company_id) AS n FROM company_sources
      WHERE enabled = 1 AND discovery_status = 'active'`).first<{ n: number }>(),
  ]);

  let row: ExampleRow | null = null;
  try {
    await ensureRadarSchema(db);
    row = await db.prepare(`SELECT c.id AS companyId, c.domain, s.careers_url AS careersUrl, s.provider,
        r.round_type AS roundType, r.amount_usd AS amountUsd, r.announced_on AS announcedOn, r.source_kind AS sourceKind
      FROM raises r
      JOIN companies c ON lower(c.domain) = lower(r.company_domain)
      JOIN company_sources s ON s.company_id = c.id AND ${ACTIVE_BOARD}
      WHERE ${HAS_OPEN}
      ORDER BY r.announced_on DESC, r.amount_usd DESC LIMIT 1`).first<ExampleRow>();
  } catch {
    row = null;
  }
  const fromRaise = Boolean(row);
  if (!row) {
    row = await db.prepare(`SELECT c.id AS companyId, c.domain, s.careers_url AS careersUrl, s.provider,
        NULL AS roundType, NULL AS amountUsd, NULL AS announcedOn, NULL AS sourceKind
      FROM companies c JOIN company_sources s ON s.company_id = c.id AND ${ACTIVE_BOARD}
      WHERE ${HAS_OPEN} ORDER BY s.last_successful_at DESC LIMIT 1`).first<ExampleRow>();
  }

  let example: HowExample | null = null;
  if (row) {
    const [n, role] = await Promise.all([
      db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE company_id = ? AND status = 'verified_open'").bind(row.companyId).first<{ n: number }>(),
      db.prepare(`SELECT title, COALESCE(NULLIF(published_at, ''), first_seen_at) AS listed, last_verified_at AS checked
        FROM jobs WHERE company_id = ? AND status = 'verified_open' ORDER BY first_seen_at DESC LIMIT 1`)
        .bind(row.companyId).first<{ title: string; listed: string; checked: string }>(),
    ]);
    example = {
      domain: row.domain,
      fromRaise,
      source: row.sourceKind ? sourceLabel(row.sourceKind) : "",
      amount: row.amountUsd ? formatAmount(row.amountUsd) : "",
      round: row.roundType ? roundLabel(row.roundType) : "",
      announced: row.announcedOn,
      boardLabel: boardLabel(row.careersUrl),
      openRoles: Number(n?.n || 0),
      roleTitle: role?.title ?? null,
      roleFirstListed: role?.listed ?? null,
      checkedAt: role?.checked ?? null,
    };
  }
  return {
    domains: Number(domains?.n || 0),
    boards: Number(boards?.n || 0),
    companies: Number(counts?.companies || 0),
    openRoles: Number(counts?.openRoles || 0),
    addedLast24h: Number(counts?.added || 0),
    example,
  };
}

export const getHowItWorksData = cache(load);
