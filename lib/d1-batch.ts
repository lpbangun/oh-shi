// D1 limits each Worker invocation to 1000 queries; chunking keeps long
// statement lists under that limit. A failure in the middle leaves the earlier
// chunks written, so the statements must be safe to run again.
export async function batchInChunks(
  database: D1Database,
  statements: D1PreparedStatement[],
  size = 50
) {
  for (let index = 0; index < statements.length; index += size) {
    await database.batch(statements.slice(index, index + size));
  }
}
