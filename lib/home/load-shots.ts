import { cache } from "react";
import { homeCopy } from "./home-copy";
import { readShotDomains, type Shots } from "./site-shots";

export const getShots = cache(async (db: D1Database): Promise<Shots> => {
  // An empty list is not kept, so the first pictures show at once.
  const domains = await homeCopy(db, "site-shots", async () => { const found = await readShotDomains(db); return found.length ? found : null; }).catch(() => null);
  return new Set(domains ?? []);
});
