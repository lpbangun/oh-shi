/**
 * The database of one request. It works as the real one, and it tells when a
 * read or write failed. Many sections of a page catch that error and leave
 * their part out, so the page still opens; such a page must not be stored.
 */
const watched = new WeakMap<object, D1PreparedStatement>();
const databases = new WeakMap<object, D1Database>();

/** The same object for each request. Use it to remember "this database is ready"; the watched one is new each time. */
export const realDatabase = (db: D1Database) => databases.get(db) || db;

/** A table or column that is not there yet is handled by the code that reads it. */
const isExpected = (error: unknown) => /no such (?:table|column)/i.test(error instanceof Error ? error.message : String(error));

export function watchDatabase(db: D1Database, onFail: (error: unknown) => void): D1Database {
  const watch = async <T>(work: Promise<T>) => {
    try {
      return await work;
    } catch (error) {
      if (!isExpected(error)) onFail(error);
      throw error;
    }
  };
  const wrap = (real: D1PreparedStatement): D1PreparedStatement => {
    const statement = {
      bind: (...values: unknown[]) => wrap(real.bind(...values)),
      first: (...args: [string]) => watch(real.first(...args)),
      all: () => watch(real.all()),
      run: () => watch(real.run()),
      raw: (...args: [{ columnNames: true }]) => watch(real.raw(...args)),
    } as unknown as D1PreparedStatement;
    watched.set(statement, real);
    return statement;
  };
  const own = {
    prepare: (query: string) => wrap(db.prepare(query)),
    batch: (statements: D1PreparedStatement[]) => watch(db.batch(statements.map((statement) => watched.get(statement) || statement))),
    exec: (query: string) => watch(db.exec(query)),
    withSession: (...args: Parameters<D1Database["withSession"]>) => db.withSession(...args),
    dump: () => db.dump(),
  } as D1Database;
  databases.set(own, realDatabase(db));
  return own;
}

/** Cloudflare's own words are no help to a visitor or an agent. */
export const isDatabaseBusy = (error: unknown) =>
  /D1_ERROR.*(?:overloaded|reset|timed? ?out|too many|exceeded)|D1 DB is overloaded/i.test(error instanceof Error ? error.message : String(error));
