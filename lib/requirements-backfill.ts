import { REQUIREMENTS_VERSION, requirementBindings } from "./job-requirements";

/**
 * Read visa, citizenship and experience rules for stored jobs from the text we
 * already hold. Reads one page by id, writes each row once per rules version,
 * and makes no outside request.
 */
export async function backfillJobRequirements(database: D1Database, after: string, limit: number) {
  const page = await database.prepare(`SELECT id, description FROM jobs
    WHERE id > ? AND requirements_version < ? ORDER BY id LIMIT ?`)
    .bind(after, REQUIREMENTS_VERSION, limit).all<{ id: string; description: string | null }>();
  let stated = 0;
  const updates = page.results.map((job) => {
    const values = requirementBindings(job.description);
    if (values.slice(0, 3).some((value) => value !== null)) stated += 1;
    return database.prepare(`UPDATE jobs SET visa_sponsorship=?, work_eligibility=?,
      min_years=?, requirements_version=? WHERE id=?`).bind(...values, job.id);
  });
  for (let index = 0; index < updates.length; index += 50) {
    await database.batch(updates.slice(index, index + 50));
  }
  return {
    read: page.results.length,
    stated,
    next_after: page.results.length === limit ? page.results[page.results.length - 1].id : null,
  };
}
