import { expirePosts } from "./store";
import { finishRemovals } from "./removals";

/**
 * Deletes old personal data once a day. It runs with the board refresh, because the
 * promise on /privacy must hold when the post scan rests or has no money left.
 */
export async function tidyPeople(db: D1Database, now = new Date()) {
  const key = "people-tidy", day = now.toISOString().slice(0, 10);
  const last = await db.prepare("SELECT value FROM app_meta WHERE key = ?").bind(key).first<{ value: string }>();
  if (last?.value === day) return false;
  await expirePosts(db, now);
  await finishRemovals(db, now);
  // Written last, so a day that failed is tried again at the next refresh.
  await db.prepare("INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, day).run();
  return true;
}
