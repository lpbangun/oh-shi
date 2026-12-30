import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { singleRoleSql } from "@/lib/posting-kind";
import { homeCopy } from "./home-copy";
import { oldAsNew, type OldAsNewRow } from "./old-as-new";
import { ownBoardSql, READ_AND_RIGHT, RECENT_READ } from "./own-board";
import { postedAgain, postGroupsSql, type PostGroup } from "./posted-again";

/** Rows kept for each list. The page can show fewer. */
const ROWS = 6;
/** These counts change once a day at most, and they read all posts of the last months. */
const FRESH_MS = 2.25 * 60 * 60_000;

/** "Before you apply": jobs posted more than once, and old jobs with a new date. The jobs listed for over a year are in long-open.ts. */
export const getBeforeYouApply = () => homeCopy(env.DB, "before-you-apply", async () => {
  await ensureDatabase();
  const [groups, dated] = await Promise.all([
    env.DB.prepare(postGroupsSql(singleRoleSql("j"))).all<Omit<PostGroup, "dates"> & { dates: string }>(),
    env.DB.prepare(`SELECT j.id, j.title, c.name AS company, c.slug, c.domain,
        j.published_at AS published, j.first_seen_at AS seen, j.source_updated_at AS updated
      FROM jobs j JOIN companies c ON c.id = j.company_id
      WHERE j.status = 'verified_open' AND j.last_verified_at >= ${RECENT_READ} AND j.source_updated_at > COALESCE(NULLIF(j.published_at, ''), '') AND ${singleRoleSql("j")}`).all<OldAsNewRow>(),
  ]);
  const again = postedAgain(groups.results.map((group) => ({ ...group, dates: JSON.parse(group.dates) as string[] })));
  const old = oldAsNew(dated.results);
  // Only companies whose job board is proven to be their own are named.
  const slugs = [...new Set([...again.companies, ...again.jobs, ...old.examples].map((row) => row.slug))];
  const own = new Set(READ_AND_RIGHT);
  if (slugs.length) {
    const { results } = await env.DB.prepare(`SELECT c.slug FROM companies c WHERE c.slug IN (${slugs.map(() => "?").join(",")}) AND ${ownBoardSql("c.id", "c.domain")}`)
      .bind(...slugs).all<{ slug: string }>();
    for (const { slug } of results) own.add(slug);
  }
  const named = <T extends { slug: string }>(list: T[]) => list.filter((row) => own.has(row.slug)).slice(0, ROWS);
  return { again: { ...again, companies: named(again.companies), jobs: named(again.jobs) }, old: { ...old, examples: named(old.examples) } };
}, FRESH_MS);
