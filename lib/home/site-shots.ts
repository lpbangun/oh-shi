/**
 * Pictures of company home pages. The daily job (scripts/site-shots/capture.mjs) takes them
 * and the database keeps them as base64. A company without one gets a coloured panel with its name.
 */
import { isPublicHost } from "../site-icon";

/** drizzle/0033_site_shots.sql must contain exactly this statement. */
export const SITE_SHOTS_SCHEMA = `CREATE TABLE IF NOT EXISTS site_shots (
  domain TEXT PRIMARY KEY,
  type TEXT NOT NULL DEFAULT '',
  image TEXT,
  taken_at TEXT NOT NULL
)`;
/** The same pictures, 720 pixels wide, for the small places. drizzle/0039_site_shots_small.sql must contain exactly this statement. */
export const SMALL_SHOTS_SCHEMA = `CREATE TABLE IF NOT EXISTS site_shots_small (
  domain TEXT PRIMARY KEY,
  image TEXT NOT NULL
)`;
export const MAX_IMAGE_CHARS = 600_000;
/** Take a picture again after this many days, and try a site that refused us again after fewer. */
const KEEP_DAYS = 90, RETRY_DAYS = 21;

export type SiteShot = { domain: string; type: string; image: string | null; /** The same picture, 720 pixels wide. */ small?: string; takenAt: string };
/**
 * Sites whose first screen shows people who can be recognized. We checked the pictures by eye, never
 * with face detection. A company here gets the coloured panel; add one when a picture shows a person.
 */
export const SHOWS_PEOPLE: ReadonlySet<string> = new Set([
  "acquisition.com", "garagedoordoctor.biz", "joyfytech.in", "launchpointhq.com", "recofeed.com",
]);

export type Shots = ReadonlySet<string>;

export const shotUrl = (shots: Shots, domain: string | null | undefined) => (domain && shots.has(domain) && !SHOWS_PEOPLE.has(domain) ? `/site-shots/${domain}.webp` : null);

const isMissingTable = (error: unknown) => /no such table/i.test(error instanceof Error ? error.message : String(error));

/** The domains that have a picture. Without the table there are none, and the page shows panels. */
export async function readShotDomains(db: D1Database): Promise<string[]> {
  try {
    return (await db.prepare("SELECT domain FROM site_shots WHERE image IS NOT NULL").all<{ domain: string }>()).results.map((row) => row.domain);
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }
}

export const readShot = async (db: D1Database, domain: string) => {
  if (SHOWS_PEOPLE.has(domain)) return null;
  try {
    return await db.prepare("SELECT type, image FROM site_shots WHERE domain = ? AND image IS NOT NULL").bind(domain).first<{ type: string; image: string }>();
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
};

/** The small picture, or the large one with "whole" set when the small one is not made yet. */
export async function readSmallShot(db: D1Database, domain: string): Promise<{ type: string; image: string; whole: boolean } | null> {
  if (SHOWS_PEOPLE.has(domain)) return null;
  let smallError: unknown;
  let small: { image: string } | null = null;
  try {
    small = await db.prepare("SELECT image FROM site_shots_small WHERE domain = ?").bind(domain).first<{ image: string }>();
  } catch (error) {
    if (!isMissingTable(error)) smallError = error;
  }
  if (small) return { type: "image/webp", image: small.image, whole: false };
  const large = await readShot(db, domain);
  if (!large && smallError) throw smallError;
  return large && { ...large, whole: true };
}

/** The answer for /site-shots/<domain>.webp: the picture, no picture, or a temporary error when the database could not answer. */
export async function shotResponse(db: D1Database, domain: string, small: boolean): Promise<Response> {
  let shot: { type: string; image: string; whole?: boolean } | null;
  try {
    shot = await (small ? readSmallShot(db, domain) : readShot(db, domain));
  } catch {
    // A failed database is no proof that the picture does not exist. The browser and the store must not keep this.
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "10" } });
  }
  // The large picture stands in for a small one for a short time only.
  const age = shot?.whole ? 3_600 : 604_800;
  if (!shot) return new Response(null, { status: 404, headers: { "Cache-Control": "public, max-age=600" } });
  return new Response(Uint8Array.from(atob(shot.image), (char) => char.charCodeAt(0)), {
    headers: { "Content-Type": shot.type, "Cache-Control": `public, max-age=${age}`, "X-Content-Type-Options": "nosniff" },
  });
}

/** Large pictures that have no small one yet. */
export async function missingSmall(db: D1Database, limit: number): Promise<string[]> {
  await db.prepare(SITE_SHOTS_SCHEMA).run();
  await db.prepare(SMALL_SHOTS_SCHEMA).run();
  return (await db.prepare("SELECT domain FROM site_shots WHERE image IS NOT NULL AND domain NOT IN (SELECT domain FROM site_shots_small) ORDER BY taken_at DESC, domain LIMIT ?")
    .bind(limit).all<{ domain: string }>()).results.map((row) => row.domain).filter((domain) => !SHOWS_PEOPLE.has(domain));
}

// The first bytes of a WebP file, in base64: a page that is not a picture is never stored.
const isWebp = (image: unknown): image is string => typeof image === "string" && image.length <= MAX_IMAGE_CHARS && /^UklGR[A-Za-z0-9+/]+={0,2}$/.test(image);

/** Returns the clean record, or the name of the first bad field. */
export function validateShot(value: unknown): SiteShot | string {
  const item = value as Record<string, unknown> | null;
  const domain = String(item?.domain || "").toLowerCase();
  if (!isPublicHost(domain)) return "domain";
  const time = Date.parse(String(item?.takenAt || ""));
  if (!Number.isFinite(time)) return "takenAt";
  const takenAt = new Date(time).toISOString();
  if (item?.image === null) return { domain, type: "", image: null, takenAt };
  const { type, image } = item as { type: unknown; image: unknown };
  if (type !== "image/webp") return "type";
  if (!isWebp(image)) return "image";
  if (item?.small === undefined) return { domain, type, image, takenAt };
  return isWebp(item.small) ? { domain, type, image, small: item.small, takenAt } : "small";
}

export async function saveShot(db: D1Database, shot: SiteShot) {
  await db.prepare(SITE_SHOTS_SCHEMA).run();
  // A failed try keeps the picture that we have.
  await db.prepare(`INSERT INTO site_shots (domain, type, image, taken_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(domain) DO UPDATE SET taken_at = excluded.taken_at,
      type = CASE WHEN excluded.image IS NULL THEN site_shots.type ELSE excluded.type END,
      image = COALESCE(excluded.image, site_shots.image)`).bind(shot.domain, shot.type, shot.image, shot.takenAt).run();
  if (!shot.image) return;
  // A new large picture never keeps the small form of the old one.
  if (shot.small) await saveSmallShot(db, shot.domain, shot.small);
  else { await db.prepare(SMALL_SHOTS_SCHEMA).run(); await db.prepare("DELETE FROM site_shots_small WHERE domain = ?").bind(shot.domain).run(); }
}

/** The small form of a picture that we have. Without the large one, nothing is stored. */
export async function saveSmallShot(db: D1Database, domain: string, image: string) {
  await db.prepare(SMALL_SHOTS_SCHEMA).run();
  await db.prepare(`INSERT INTO site_shots_small (domain, image) SELECT domain, ?2 FROM site_shots WHERE domain = ?1 AND image IS NOT NULL
    ON CONFLICT(domain) DO UPDATE SET image = excluded.image`).bind(domain, image).run();
}

/** Companies that the home page can show and that need a picture: early signals first, then large raises, then new jobs. */
export async function wantedShots(db: D1Database, limit: number, now = new Date()): Promise<string[]> {
  await db.prepare(SITE_SHOTS_SCHEMA).run();
  const ago = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const { results } = await db.prepare(`WITH wanted AS (
      SELECT company_domain AS domain, 0 AS part, 0 AS size FROM hiring_statements WHERE hidden = 0 AND posted_at >= ?1
      UNION ALL SELECT company_domain, 1, amount_usd FROM raises WHERE announced_on >= ?2 AND amount_usd IS NOT NULL AND (country IS NULL OR country IN ('US','CA'))
      UNION ALL SELECT c.domain, 2, COUNT(*) FROM jobs JOIN companies c ON c.id = jobs.company_id
        WHERE jobs.status = 'verified_open' AND jobs.published_at >= ?3 GROUP BY c.domain
    ), best AS (SELECT domain, MIN(part) AS part, MAX(size) AS size FROM wanted WHERE domain IS NOT NULL AND domain <> '' GROUP BY domain)
    SELECT best.domain FROM best LEFT JOIN site_shots s ON s.domain = best.domain
    WHERE s.domain IS NULL OR s.taken_at < CASE WHEN s.image IS NULL THEN ?4 ELSE ?5 END
    ORDER BY part, size DESC, best.domain LIMIT ?6`)
    .bind(ago(14), ago(30).slice(0, 10), ago(3), ago(RETRY_DAYS), ago(KEEP_DAYS), limit).all<{ domain: string }>();
  return results.map((row) => row.domain).filter((domain) => isPublicHost(domain) && !SHOWS_PEOPLE.has(domain));
}
