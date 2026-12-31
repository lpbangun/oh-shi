import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { AGAIN_SQL, CHECKED_SQL, lookOut, OLDER_SQL, PLACES_SQL, YEAR_SQL, type AgainRow, type OlderRow, type PlacesRow, type YearRow } from "../lib/home/look-out-lists";
import { ownBoardSql } from "../lib/home/own-board";
import { boardTag, contactLink, deckOrder, signalCompanies } from "../lib/home/signal-cards";
import { yearlyTop } from "../lib/pay-range";
import { validateStatement, type HiringStatement } from "../lib/people/store";
import { placeCountry, placesIn } from "../lib/places";

const statement = (over: Partial<HiringStatement> = {}): HiringStatement => ({
  id: "7541188948400963584", url: "https://www.linkedin.com/posts/ann-lee_hiring-activity-7541188948400963584-ab12", personName: "Ann Lee", personHandle: "in/ann-lee-1",
  personTitle: "CEO", companyName: "Northwind", companyDomain: null, roles: ["Head of Design", "Engineer"], unpostedRoles: [], contact: null,
  postedAt: "2026-12-20T10:00:00.000Z", boardStatus: "unknown", boardUrl: null, boardRoleCount: null, boardCheckedAt: null, ...over,
});

test("a LinkedIn post is accepted, and its handle never mixes with an X handle", () => {
  assert.equal(typeof validateStatement(statement()), "object");
  assert.equal(typeof validateStatement(statement({ url: "https://www.linkedin.com/feed/update/urn:li:activity:7541188948400963584" })), "object");
  assert.equal(validateStatement(statement({ personHandle: "ann" })), "personHandle");
  assert.equal(validateStatement(statement({ url: "https://x.com/ann/status/2130000000000000001" })), "personHandle");
  assert.equal(validateStatement(statement({ url: "https://linkedin.example/posts/ann" })), "url");
});

test("the button says what its link opens", () => {
  const link = (over: Partial<HiringStatement>) => contactLink(signalCompanies([statement(over)], false)[0].people[0]);
  assert.deepEqual(link({}), { text: "Connect with Ann", where: " on LinkedIn", href: "https://www.linkedin.com/in/ann-lee-1" });
  const x = { url: "https://x.com/ann/status/2130000000000000001", personHandle: "ann" };
  assert.equal(link({ ...x, contact: "dm" }).href, "https://x.com/ann");
  assert.equal(link(x).href, x.url);
  assert.equal(link({ contact: "email" }).href, statement().url);
});

test("an unposted company keeps all its roles and counts the hidden ones, and the newest post comes first", () => {
  const [hidden] = signalCompanies([statement({ unpostedRoles: ["Engineer"] })], true);
  assert.deepEqual([hidden.roles, hidden.hidden], [["Engineer", "Head of Design"], 1]);
  const other = (postedAt: string) => signalCompanies([statement({ id: "7541188948400963585", companyName: "Contoso", roles: [], postedAt })], false);
  assert.deepEqual(deckOrder([hidden], other("2026-01-01T00:00:00.000Z")).map((item) => item.company), ["Northwind", "Contoso"]);
  assert.deepEqual(deckOrder([hidden], other("2027-06-01T00:00:00.000Z")).map((item) => item.company), ["Contoso", "Northwind"]);
});

test("a card has a mark only for a role that is on no job board; a listed role keeps its link", () => {
  const tag = (over: Partial<HiringStatement>, unposted = false) => { const [item] = signalCompanies([statement(over)], unposted); return [boardTag(item), item.listed]; };
  const boardUrl = "https://jobs.ashbyhq.com/northwind/1";
  assert.deepEqual(tag({ boardStatus: "unposted", unpostedRoles: ["Engineer"], boardUrl }, true), ["1 of 2 not on the job board", null]);
  assert.deepEqual(tag({ boardStatus: "posted", boardUrl }), ["", boardUrl]);
  assert.deepEqual(tag({ boardUrl }), ["", null], "a board that we could not compare is not a listing");
  assert.deepEqual(tag({ boardStatus: "posted", boardUrl, roles: [] }), ["", null], "a post with no named role has nothing to compare");
});

test("the top of a pay label is one year of pay", () => {
  assert.equal(yearlyTop("$160K–$230K"), 230_000);
  assert.equal(yearlyTop("$450K–$500K OTE"), 500_000);
  assert.equal(yearlyTop("$40–$50/hr"), 104_000);
  assert.equal(yearlyTop("$85,000"), 85_000);
  assert.equal(yearlyTop(""), null);
});

test("cities belong to one country", () => {
  assert.deepEqual(placesIn("Toronto, Ontario").map(placeCountry), ["ca"]);
  assert.ok(placesIn("New York City").includes("New York"));
  assert.equal(placeCountry("New York"), "us");
});

test("What to Look Out For: which jobs count, their notes, and the number is the list", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE companies (id TEXT, slug TEXT, name TEXT, domain TEXT); CREATE TABLE jobs (id INTEGER PRIMARY KEY, company_id TEXT, external_id TEXT, title TEXT, location TEXT, provider TEXT, source_id TEXT, status TEXT, published_at TEXT, source_updated_at TEXT, last_verified_at TEXT, posting_kind TEXT)");
  db.exec("INSERT INTO companies VALUES ('a', 'northwind', 'Northwind', 'northwind.example'), ('b', 'contoso', 'Contoso', 'contoso.example')");
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  let id = 0;
  type Over = { place?: string; provider?: string; board?: string; closed?: boolean; checked?: number; shown?: number; kind?: string };
  const add = (company: string, title: string, days: number, over: Over = {}) => db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id += 1, company, `x${id}`, title, over.place ?? "Austin", over.provider ?? "ashby", over.board ?? company, over.closed ? "verified_closed" : "verified_open", ago(days), over.shown === undefined ? null : ago(over.shown), ago(over.checked ?? 0), over.kind ?? "role");
  add("a", "Seller", 12, { closed: true }); add("a", "seller ", 2); add("a", "Seller", 2); add("a", "Seller", 3, { place: "Toronto" }); add("a", "Seller", 200, { closed: true });
  add("a", "Engineer", 10, { closed: true }); add("a", "Engineer", 1);
  add("a", "Talent pool", 9, { kind: "open_application" }); add("a", "Talent pool", 3, { kind: "open_application" });
  add("b", "Gone", 9, { closed: true }); add("b", "Gone", 3, { closed: true });
  add("b", "Moved", 9, { closed: true, board: "old", provider: "lever" }); add("b", "Moved", 4);
  add("b", "Copy", 9, { provider: "yc" }); add("b", "Copy", 3, { provider: "yc" });
  add("b", "Old read", 9, { board: "stale", checked: 7 }); add("b", "Old read", 3, { board: "stale", checked: 7 }); add("b", "Old", 800, { board: "stale", checked: 7, shown: 8 });
  add("b", "Gone since", 11, { checked: 1 }); add("b", "Gone since", 5);
  add("b", "Twins", 6); add("b", "Twins", 6);
  add("a", "Two years", 730); add("a", "Three years", 1095, { shown: 7 }); add("a", "Two years", 730, { place: "Boston" }); add("a", "Too old", 2500);
  for (const day of [40, 41, 42, 43, 44]) add("b", `Automatic ${day}`, day, { shown: 1 });
  for (let i = 0; i < 12; i += 1) add("b", `Same date ${i}`, 700, { board: "bulk" });

  const again = db.prepare(AGAIN_SQL).all().map((row) => ({ ...row, posts: JSON.parse(String(row.posts)) })) as unknown as AgainRow[];
  const places = db.prepare(PLACES_SQL).all().map((row) => ({ ...row, posts: JSON.parse(String(row.posts)) })) as unknown as PlacesRow[];
  const input = { at: "", today: "", checked: Number(db.prepare(CHECKED_SQL).get()!.checked), again, places, year: db.prepare(YEAR_SQL).all() as unknown as YearRow[], older: db.prepare(OLDER_SQL).all() as unknown as OlderRow[] };
  const data = lookOut({ ...input, named: new Set(["northwind", "contoso"]) });
  assert.deepEqual(data.lists.again.map((row) => row.title), ["Engineer", "seller", "Twins"], "newest post first");
  assert.match(data.lists.again[0].note, /^2 posts, \d+ \w+ and \d+ \w+$/);
  assert.match(data.lists.again[1].note, /^3 posts on 2 days, /);
  assert.match(data.lists.again[2].note, /^Both posts on /);
  assert.equal(data.lists.again[0].id, 7, "the link opens the post that is open");
  assert.deepEqual(data.lists.year.map((row) => row.title), ["Two years", "Two years", "Three years"]);
  assert.deepEqual(data.examples.year.map((row) => [row.part, row.whole]), [[3, 7]]);
  assert.deepEqual(data.lists.older.map((row) => row.title), ["Three years"], "days with many changes are automatic");
  assert.equal(data.checked, 16, "every open job that we could check");
  const fewer = lookOut({ ...input, named: new Set(["contoso"]) });
  assert.deepEqual(fewer.found, { again: 3, places: 0, year: 3, older: 1 }, "the methods page tells how many jobs fit the rules");
  assert.deepEqual([fewer.lists.again.length, fewer.lists.year.length, fewer.examples.older.length], [1, 0, 0], "a company that we may not name is not counted");
});


test("What to Look Out For: one role in many places is counted once, with its places", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE companies (id TEXT, slug TEXT, name TEXT, domain TEXT); CREATE TABLE jobs (id INTEGER PRIMARY KEY, company_id TEXT, external_id TEXT, title TEXT, location TEXT, provider TEXT, source_id TEXT, status TEXT, published_at TEXT, source_updated_at TEXT, last_verified_at TEXT, posting_kind TEXT)");
  db.exec("INSERT INTO companies VALUES ('a', 'northwind', 'Northwind', 'northwind.example'), ('b', 'contoso', 'Contoso', 'contoso.example'), ('c', 'fabrikam', 'Fabrikam', 'fabrikam.example')");
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  let id = 0;
  const add = (company: string, title: string, days: number, place: string) => db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id += 1, company, `x${id}`, title, place, "ashby", company, "verified_open", ago(days), ago(days), ago(0), "role");
  ["A", "B", "C", "D", "E"].forEach((place, index) => add("a", "Field Engineer", 10 - index, place));
  ["F", "G", "H", "I", "J"].forEach((place, index) => add("b", "Data Analyst", 5 - index, place));
  ["K", "L", "M", "N", "O"].forEach((place, index) => add("c", "Support Lead", 15 - index, place));
  ["A", "A", "A", "B", "C", "D"].forEach((place, index) => add("a", "Sales Lead", 20 - index, place));

  const places = db.prepare(PLACES_SQL).all().map((row) => ({ ...row, posts: JSON.parse(String(row.posts)) })) as unknown as PlacesRow[];
  assert.deepEqual(places.map((row) => String(row.title)).sort(), ["Data Analyst", "Field Engineer", "Support Lead"], "6 posts in 4 places is not a role in many places");
  const data = lookOut({ at: "", today: "", checked: 0, again: [], places, year: [], older: [], named: new Set(["northwind", "contoso"]) });
  assert.equal(data.found.places, 3, "a company that we may not name is still counted in found");
  assert.deepEqual(data.lists.places.map((row) => row.title), ["Data Analyst", "Field Engineer"], "newest first, and only companies we may name");
  const field = data.lists.places.find((row) => row.title === "Field Engineer")!;
  assert.equal(field.note, "5 posts in 5 places");
  assert.equal(field.place, "A; B and 3 more");
  assert.equal(field.id, 5);
  assert.ok(!data.lists.places.some((row) => row.company === "Fabrikam"), "the unnamed company is not listed");
  assert.equal(data.lists.places.length, 2, "the block shows the number of rows in lists.places");
});

test("a company is named only when its web domain is in its own job posts", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE companies (id TEXT, domain TEXT); CREATE TABLE jobs (company_id TEXT, status TEXT, canonical_url TEXT, description TEXT, last_verified_at TEXT)");
  const add = (id: string, domain: string, url: string, text: string | null, status = "verified_open", age = 0) => {
    db.prepare("INSERT INTO companies VALUES (?, ?)").run(id, domain);
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?)").run(id, status, url, text, new Date(Date.now() - age * 86_400_000).toISOString());
  };
  add("link", "one.example", "https://www.one.example/careers/1", null);
  add("text", "two.example", "https://jobs.example/2", "Write to jobs@Two.example today.");
  add("wrong", "three.example", "https://jobs.example/three", "Another company with the name Three.");
  add("tail", "four.example", "https://jobs.example/4", "See twentyfour.example for more.");
  add("closed", "five.example", "https://five.example/5", null, "verified_closed");
  add("empty", "", "https://six.example/6", "Text");
  const own = db.prepare(`SELECT c.id FROM companies c WHERE ${ownBoardSql("c.id", "c.domain")}`).all().map((item) => item.id);
  assert.deepEqual(own, ["link", "text"]);
});
