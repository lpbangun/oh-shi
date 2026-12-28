/**
 * The database of one request. It works as the real one, and it tells when a
 * read or write failed. Many sections of a page catch that error and leave
 * their part out, so the page still opens; such a page must not be stored.
 * It also tells how many rows each query read, for the daily stop.
 */
const watched = new WeakMap<object, D1PreparedStatement>();
const databases = new WeakMap<object, D1Database>();

/** The same object for each request. Use it to remember "this database is ready"; the watched one is new each time. */
export const realDatabase = (db: D1Database) => databases.get(db) || db;

/** A table or column that is not there yet is handled by the code that reads it. */
const isExpected = (error: unknown) => /no such (?:table|column)/i.test(error instanceof Error ? error.message : String(error));

export function watchDatabase(db: D1Database, onFail: (error: unknown) => void, onRead: (rows: number) => void = () => {}): D1Database {
  const watch = async <T>(work: Promise<T>) => {
    try {
      return await work;
    } catch (error) {
      if (!isExpected(error)) onFail(error);
      throw error;
    }
  };
  const count = <T extends D1Result>(result: T) => { onRead(result.meta?.rows_read || 0); return result; };
  const wrap = (real: D1PreparedStatement): D1PreparedStatement => {
    const statement = {
      bind: (...values: unknown[]) => wrap(real.bind(...values)),
      // first() of D1 gives no row count, and it reads the whole result too.
      first: async (column?: string) => {
        const [row] = count(await watch(real.all<Record<string, unknown>>())).results;
        if (!row || column === undefined) return row ?? null;
        if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
        return row[column];
      },
      all: async () => count(await watch(real.all())),
      run: async () => count(await watch(real.run())),
      raw: (...args: [{ columnNames: true }]) => watch(real.raw(...args)),
    } as unknown as D1PreparedStatement;
    watched.set(statement, real);
    return statement;
  };
  const own = {
    prepare: (query: string) => wrap(db.prepare(query)),
    batch: async (statements: D1PreparedStatement[]) =>
      (await watch(db.batch(statements.map((statement) => watched.get(statement) || statement)))).map(count),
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
