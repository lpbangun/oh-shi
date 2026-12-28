import { waitUntil } from "cloudflare:workers";
import { savedCopy } from "./saved-copy";

/** A saved copy that is renewed after the page has been sent. */
export const homeCopy = <T>(db: D1Database, name: string, load: () => Promise<T>, freshMs?: number) =>
  savedCopy(db, name, load, { later: waitUntil, freshMs });
