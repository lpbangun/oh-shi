/**
 * Read model for "new today" on the home page. It uses the date that the
 * company published the role, not the date we first saw it: a board that we
 * add today brings hundreds of old roles.
 */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { PAY_UNKNOWN } from "../pay-range";
import { singleRoleSql } from "../posting-kind";
import { stageWithYear } from "../stage-label";
import { groupByCompany, NEW_WINDOWS, pickWindow, type NewPostingGroup } from "./new-postings-pick";
import { homeCopy } from "./home-copy";

export type NewPostings = { days: number; roles: number; companies: number; groups: NewPostingGroup[]; /** The longest window, newest posting first, for the paged list. */ week: NewPostingGroup[] };

type Row = {
  id: string; title: string; location: string | null; compensation: string | null; published_at: string;
  name: string; slug: string; domain: string | null; stage: string | null; label: string | null; funded: string | null;
  family: string; remote: string;
};

export const getNewPostings = cache((db: D1Database) => homeCopy(db, "postings", () => readNewPostings(db)));

async function readNewPostings(db: D1Database): Promise<NewPostings> {
  await ensureDatabase();
  const now = new Date();
  const since = new Date(now.getTime() - NEW_WINDOWS[NEW_WINDOWS.length - 1] * 86_400_000).toISOString();
  const { results } = await db.prepare(`SELECT jobs.id, jobs.title, jobs.location, jobs.compensation, jobs.published_at, jobs.role_family AS family, jobs.remote_status AS remote,
      c.name, c.slug, c.domain, c.stage, c.latest_funding_label AS label, c.latest_funding_date AS funded
    FROM jobs JOIN companies c ON c.id = jobs.company_id
    WHERE jobs.status = 'verified_open' AND ${singleRoleSql()} AND jobs.published_at >= ? AND jobs.published_at <= ?
    ORDER BY jobs.published_at DESC LIMIT 2000`).bind(since, now.toISOString()).all<Row>();
  const all = results.map((row) => ({
    id: row.id, title: row.title, location: row.location || "", pay: !row.compensation || row.compensation === PAY_UNKNOWN ? "" : row.compensation,
    publishedAt: row.published_at, company: row.name, slug: row.slug, domain: row.domain || "", family: row.family, remote: row.remote === "Remote",
    stage: stageWithYear({ stage: row.stage || "", latestFundingLabel: row.label || "", latestFundingDate: row.funded }),
  }));
  const { days, rows } = pickWindow(all, now);
  const groups = groupByCompany(rows);
  return { days, roles: rows.length, companies: groups.length, groups, week: groupByCompany(all).sort((a, b) => b.roles[0].publishedAt.localeCompare(a.roles[0].publishedAt)) };
}
