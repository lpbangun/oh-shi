/**
 * Read model for the signals column of the home page: people who said they are hiring in
 * the last 14 days, the most useful contact first. When there are too few, companies
 * with a recent raise and live jobs fill the space. Old statements never do.
 */
import { cache } from "react";
import { ensureDatabase } from "../data";
import { WINDOW_DAYS } from "../people/scan";
import { readStatements, type HiringStatement } from "../people/store";
import { pickStatements } from "./people-hiring-pick";
import { getRaisesBand, type BandRaise } from "./raises-band";

export const MAX_PEOPLE = 30;
/** Below this many people, raises fill the list up to this number. */
export const FILL_TO = 10;

export type PeopleHiring = {
  windowDays: number;
  /** Different people in the window, before the display cap. */
  total: number;
  unposted: HiringStatement[];
  others: HiringStatement[];
  raises: BandRaise[];
};

export const getPeopleHiring = cache(async (db: D1Database): Promise<PeopleHiring> => {
  await ensureDatabase();
  const now = new Date();
  const picked = pickStatements(await readStatements(db, WINDOW_DAYS, now), now);
  const shown = picked.slice(0, MAX_PEOPLE);
  let raises: BandRaise[] = [];
  if (shown.length < FILL_TO) {
    const band = await getRaisesBand(db);
    const named = new Set(shown.map((row) => row.companyName.toLowerCase()));
    if (band?.windowDays === 30) raises = band.hiring.filter((raise) => !named.has(raise.name.toLowerCase())).slice(0, FILL_TO - shown.length);
  }
  return {
    windowDays: WINDOW_DAYS, total: new Set(picked.map((row) => row.personHandle.toLowerCase())).size, raises,
    unposted: shown.filter((row) => row.boardStatus === "unposted"),
    others: shown.filter((row) => row.boardStatus !== "unposted"),
  };
});
