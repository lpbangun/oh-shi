import { PAY_UNKNOWN, formatPayRange, parsePayRange } from "./pay-range";

/**
 * Fill pay on stored jobs from the posting text we already hold. Reads one page
 * of jobs by id, touches only rows with no pay, and makes no outside request.
 */
export async function backfillPayRanges(database: D1Database, after: string, limit: number) {
  const page = await database.prepare(`SELECT id, description FROM jobs
    WHERE id > ? AND compensation=? ORDER BY id LIMIT ?`)
    .bind(after, PAY_UNKNOWN, limit).all<{ id: string; description: string | null }>();
  const updates = page.results.flatMap((job) => {
    const pay = parsePayRange(job.description || "");
    return pay ? [database.prepare("UPDATE jobs SET compensation=? WHERE id=? AND compensation=?")
      .bind(formatPayRange(pay), job.id, PAY_UNKNOWN)] : [];
  });
  for (let index = 0; index < updates.length; index += 50) {
    await database.batch(updates.slice(index, index + 50));
  }
  return {
    read: page.results.length,
    filled: updates.length,
    next_after: page.results.length === limit ? page.results[page.results.length - 1].id : null,
  };
}
