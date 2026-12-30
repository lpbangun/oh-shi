import { env } from "cloudflare:workers";
import { ensureDatabase } from "@/lib/data";
import { ownTextSaysAgency, textProof } from "@/lib/startup-proof";
import { homeCopy } from "./home-copy";
import { AGAIN_SQL, CHECKED_SQL, lookOut, OLDER_SQL, PLACES_SQL, READ_SQL, YEAR_SQL, type AgainRow, type OlderRow, type PlacesRow, type YearRow } from "./look-out-lists";
import { ownBoardSql, READ_AND_RIGHT, TAKEN_OUT } from "./own-board";

/** Boards are read all day. One new copy an hour keeps the lists fresh and the database quiet. */
const FRESH_MS = 60 * 60_000;

/** The companies of the lists that we may name: the board is their own, and they do not post jobs for others. */
async function mayName(slugs: string[]) {
  const right = READ_AND_RIGHT.map((domain) => `'${domain}'`).join(","), out = TAKEN_OUT.map((domain) => `'${domain}'`).join(",");
  const { results } = await env.DB.prepare(`SELECT c.slug, (SELECT json_group_array(substr(text, 1, 12000)) FROM (
      SELECT description AS text FROM jobs WHERE company_id = c.id AND status = 'verified_open' AND description <> '' LIMIT 4)) AS texts
    FROM companies c WHERE c.slug IN (SELECT value FROM json_each(?)) AND c.domain NOT IN (${out}) AND (c.domain IN (${right}) OR ${ownBoardSql("c.id", "c.domain")})`)
    .bind(JSON.stringify(slugs)).all<{ slug: string; texts: string }>();
  return results.filter((row) => !ownTextSaysAgency(textProof(JSON.parse(row.texts) as string[]))).map((row) => row.slug);
}
/** The job texts of 60 companies are about 1.500 MB: small enough for one answer. */
const GROUP = 60;

export const getLookOut = () => homeCopy(env.DB, "look-out", async () => {
  await ensureDatabase();
  const [read, all, again, places, year, older] = await env.DB.batch([READ_SQL, CHECKED_SQL, AGAIN_SQL, PLACES_SQL, YEAR_SQL, OLDER_SQL].map((sql) => env.DB.prepare(sql)));
  const { at, today } = read.results[0] as { at: string | null; today: string };
  if (!at) return null;
  const rows = {
    again: (again.results as Array<Omit<AgainRow, "posts"> & { posts: string }>).map((row) => ({ ...row, posts: JSON.parse(row.posts) as AgainRow["posts"] })),
    places: (places.results as Array<Omit<PlacesRow, "posts"> & { posts: string }>).map((row) => ({ ...row, posts: JSON.parse(row.posts) as PlacesRow["posts"] })),
    year: year.results as YearRow[], older: older.results as OlderRow[],
  };
  const slugs = [...new Set([...rows.again, ...rows.places, ...rows.year, ...rows.older].map((row) => row.slug))];
  const named = new Set<string>();
  for (let from = 0; from < slugs.length; from += GROUP) for (const slug of await mayName(slugs.slice(from, from + GROUP))) named.add(slug);
  return lookOut({ at, today, checked: Number((all.results[0] as { checked: number }).checked), ...rows, named });
}, FRESH_MS);
