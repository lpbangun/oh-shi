/** Read model for the home "likely next roles by round" block. Only the tested forecast counts. */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { likelyRoles, sentenceParts, shortTitle, whyLine, type SentencePart } from "../likely-roles";
import { nextRoleOf } from "../radar/next-roles";
import { ensureRadarSchema, readNextRoles } from "../radar/store";
import { singleRoleSql } from "../posting-kind";
import { ONLY_A_POST } from "../raise-jobs";
import { LAST_STOP, ROUND_STOPS, roundsOf } from "../raise-rounds";
import { ROUND_LABELS, roundRangeSql } from "../raises-view";
import { homeCopy } from "./home-copy";

export const COMPANIES_PER_ROUND = 5;

export type NextCompany = {
  id: string; name: string; domain: string | null; slug: string | null;
  roundLabel: string; roundInferred: boolean; amountUsd: number | null; announcedOn: string;
  /** The stored sector of the company, or null when it is not a real value. */
  sector: string | null;
  roles: Array<{ role: string; percent: string; listedNow: boolean }>;
  why: string | null;
  href: string;
  sentence: SentencePart[];
  /** Real open jobs of this company, up to three: guessed types first, then newest. */
  open: Array<{ title: string; href: string }>;
};
export type NextRound = { key: string; label: string; short: string; companies: NextCompany[]; /** Companies of this round in the window that have no guess. */ without: number };
export type NextByRound = { days: number; rounds: NextRound[] } | null;

const stopIndex = (key: string) => ROUND_STOPS.findIndex((stop) => stop.key === key);
const roundsBetween = (from: string, to = from) => roundsOf({ from: stopIndex(from), to: stopIndex(to) });

export const NEXT_ROUNDS: Array<{ key: string; label: string; short: string; rounds: string[] }> = [
  { key: "seed", label: "Seed", short: "Seed", rounds: roundsBetween("pre_seed", "seed") },
  { key: "series_a", label: "Series A", short: "A", rounds: roundsBetween("series_a") },
  { key: "series_b", label: "Series B", short: "B", rounds: roundsBetween("series_b") },
  { key: "series_c", label: "Series C", short: "C", rounds: roundsBetween("series_c") },
  { key: "series_d_plus", label: "D or later", short: "D+", rounds: roundsBetween(ROUND_STOPS[LAST_STOP].key) },
];

type Row = {
  id: string; company_name: string; company_domain: string | null; round_type: string;
  round_inferred: number; amount_usd: number | null; announced_on: string;
  t_roles: string | null; c_slug: string | null; c_sector: string | null;
};

const SCOPE = `(r.country IS NULL OR r.country IN ('US','CA')) AND NOT ${ONLY_A_POST}`;
const NOT_REAL_SECTORS = new Set(["", "Not published", "Other", "Unknown"]);
const iso = (date: Date) => date.toISOString().slice(0, 10);

function sectorOf(value: string | null) {
  const sector = (value || "").trim();
  return NOT_REAL_SECTORS.has(sector) ? null : sector;
}

export async function readNextByRound(db: D1Database, now = new Date()): Promise<NextByRound> {
  try {
    await ensureDatabase();
    await ensureRadarSchema(db);
    const roundFilter = roundRangeSql(NEXT_ROUNDS.flatMap((group) => group.rounds));
    const rows = await db.prepare(`SELECT r.id, r.company_name, r.company_domain, r.round_type, r.round_inferred,
        r.amount_usd, r.announced_on,
        (SELECT slug FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_slug,
        (SELECT sector FROM companies WHERE domain = r.company_domain LIMIT 1) AS c_sector,
        t.roles_json AS t_roles
      FROM raises r LEFT JOIN tracker_snapshots t ON t.company_domain = r.company_domain
      WHERE r.announced_on >= ? AND r.announced_on <= ? AND ${SCOPE} AND ${roundFilter.sql}
      ORDER BY r.announced_on DESC, r.amount_usd DESC, r.company_name, r.id`)
      .bind(iso(new Date(now.getTime() - 30 * 86_400_000)), iso(now), ...roundFilter.binds).all<Row>();

    // One row for each company: its newest raise.
    const newest = new Map<string, Row>();
    for (const row of rows.results) {
      const key = (row.company_domain || row.company_name).toLowerCase();
      if (!newest.has(key)) newest.set(key, row);
    }

    const groupOf = new Map<string, string>();
    for (const group of NEXT_ROUNDS) for (const round of group.rounds) groupOf.set(round, group.key);
    const buckets = new Map(NEXT_ROUNDS.map((group) => [group.key, { found: [] as NextCompany[], without: 0 }]));
    for (const row of newest.values()) {
      const bucket = buckets.get(groupOf.get(row.round_type) || "");
      if (!bucket) continue;
      const forecast = readNextRoles(row.t_roles);
      const likely = likelyRoles(forecast, {
        roundType: row.round_type, roundInferred: Boolean(row.round_inferred), announcedOn: row.announced_on,
      }, now);
      if (likely?.kind !== "forecast") {
        bucket.without += 1;
        continue;
      }
      const roundLabel = ROUND_LABELS[row.round_type] || row.round_type.replaceAll("_", " ");
      const roundInferred = Boolean(row.round_inferred);
      bucket.found.push({
        id: row.id, name: row.company_name, domain: row.company_domain, slug: row.c_slug,
        roundLabel, roundInferred, amountUsd: row.amount_usd, announcedOn: row.announced_on,
        sector: sectorOf(row.c_sector), roles: likely.roles, why: whyLine(forecast),
        href: row.c_slug ? `/company/${row.c_slug}` : `/raises?q=${encodeURIComponent(row.company_name)}`,
        sentence: sentenceParts({
          name: row.company_name, amountUsd: row.amount_usd, roundLabel, roundInferred,
          announcedOn: row.announced_on, roles: likely.roles.map((role) => role.role),
        }),
        open: [],
      });
    }

    const byNewest = (a: NextCompany, b: NextCompany) =>
      b.announcedOn.localeCompare(a.announcedOn)
      || (b.amountUsd ?? -1) - (a.amountUsd ?? -1)
      || a.name.localeCompare(b.name);
    const rounds = NEXT_ROUNDS.map((group) => {
      const bucket = buckets.get(group.key)!;
      return {
        key: group.key, label: group.label, short: group.short,
        companies: bucket.found.sort(byNewest).slice(0, COMPANIES_PER_ROUND), without: bucket.without,
      };
    });
    const shown = rounds.flatMap((round) => round.companies);
    const domains = [...new Set(shown.map((company) => company.domain).filter((domain): domain is string => Boolean(domain)))];
    // One query for all companies in the read model (at most 25).
    if (domains.length) {
      const jobs = await db.prepare(`SELECT c.domain, j.id, j.title, j.published_at, j.first_seen_at
        FROM companies c CROSS JOIN jobs j ON j.company_id = c.id
        WHERE c.domain IN (${domains.map(() => "?").join(",")})
          AND +j.status = 'verified_open' AND ${singleRoleSql("j")}
        ORDER BY COALESCE(j.published_at, j.first_seen_at) DESC, j.id`)
        .bind(...domains).all<{ domain: string; id: string; title: string; published_at: string | null; first_seen_at: string }>();
      const byDomain = Map.groupBy(jobs.results, (row) => row.domain);
      for (const company of shown) {
        if (!company.domain) continue;
        const guessed = new Set(company.roles.map((role) => role.role));
        const seen = new Set<string>();
        company.open = (byDomain.get(company.domain) || [])
          .map((job) => ({ ...job, guessed: guessed.has(nextRoleOf(job.title) || "") }))
          .sort((a, b) =>
            Number(b.guessed) - Number(a.guessed)
            || (b.published_at || b.first_seen_at).localeCompare(a.published_at || a.first_seen_at)
            || a.id.localeCompare(b.id))
          .filter((job) => {
            const key = shortTitle(job.title).toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          })
          .slice(0, 3)
          .map((job) => ({ title: job.title, href: `/job/${job.id}` }));
      }
    }
    return rounds.some((round) => round.companies.length) ? { days: 30, rounds } : null;
  } catch {
    return null;
  }
}

/** Seed, A, B, C, D+ newest first, then the second newest of each, and so on. */
export function turnOrder(rounds: NextRound[]): Array<[number, number]> {
  const order: Array<[number, number]> = [];
  const depth = Math.max(0, ...rounds.map((round) => round.companies.length));
  for (let company = 0; company < depth; company += 1) {
    rounds.forEach((round, index) => {
      if (company < round.companies.length) order.push([index, company]);
    });
  }
  return order;
}

export const getNextByRound: (db: D1Database) => Promise<NextByRound> =
  cache((db: D1Database) => homeCopy(db, "next-by-round", () => readNextByRound(db)));
