import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { singleRoleSql } from "@/lib/posting-kind";
import { homeCopy } from "./home-copy";
import { nameOnly, oldAsNew, type OldAsNewRow } from "./old-as-new";
import { ownBoardSql } from "./own-board";

/** The right side of "Before you apply": newer dates and repeated posts. The left side is long-open.ts. */
export const getOldAsNew = () => homeCopy(env.DB, "old-as-new", async () => {
  await ensureDatabase();
  const { results } = await env.DB.prepare(`SELECT j.id, j.title, j.location, c.name AS company, c.slug, c.domain,
      j.published_at AS published, j.first_seen_at AS seen, j.source_updated_at AS updated
    FROM jobs j JOIN companies c ON c.id = j.company_id WHERE j.status = 'verified_open' AND ${singleRoleSql("j")}`).all<OldAsNewRow>();
  const data = oldAsNew(results);
  const slugs = [...new Set([...data.companies, ...data.same].map((row) => row.slug))];
  if (!slugs.length) return data;
  const own = await env.DB.prepare(`SELECT c.slug FROM companies c WHERE c.slug IN (${slugs.map(() => "?").join(",")}) AND ${ownBoardSql("c.id", "c.domain")}`)
    .bind(...slugs).all<{ slug: string }>();
  return nameOnly(data, new Set(own.results.map((row) => row.slug)));
});
