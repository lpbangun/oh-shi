import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { oldAsNew, type OldAsNewRow } from "../lib/home/old-as-new";
import { postedAgain, postGroupsSql, type PostGroup } from "../lib/home/posted-again";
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

test("a card says not listed, also listed or not checked", () => {
  const tag = (over: Partial<HiringStatement>, unposted = false) => { const [item] = signalCompanies([statement(over)], unposted); return [boardTag(item), item.listed]; };
  const boardUrl = "https://jobs.ashbyhq.com/northwind/1";
  assert.deepEqual(tag({ boardStatus: "unposted", unpostedRoles: ["Engineer"], boardUrl }, true), ["1 of 2 not on the job board", null]);
  assert.deepEqual(tag({ boardStatus: "posted", boardUrl }), ["Also listed", boardUrl]);
  assert.deepEqual(tag({ boardUrl }), ["Not checked", null], "a board that we could not compare is not a listing");
  assert.deepEqual(tag({ boardStatus: "posted", boardUrl, roles: [] }), ["Not checked", null], "a post with no named role has nothing to compare");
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

test("old jobs with a new date: automatic days are not shown, one job for each company", () => {
  const now = Date.parse("2026-12-15");
  const row = (id: string, over: Partial<OldAsNewRow> = {}): OldAsNewRow => ({ id, title: `Role ${id}`, company: "Northwind", slug: "northwind", domain: "northwind.example", published: "2026-05-01", seen: "2026-06-01", updated: "2026-12-07", ...over });
  const other = { company: "Contoso", slug: "contoso" };
  const data = oldAsNew([
    row("1"), row("2", { updated: "2026-12-10", published: "2026-03-02" }), row("3", { updated: "2026-05-20" }), row("4", { updated: null }), row("5", { slug: "fabrikam", updated: "2026-10-01" }),
    ...["6", "7", "8", "9", "10"].map((id) => row(id, other)),
  ], now);
  assert.equal(data.total, 8);
  assert.deepEqual(data.examples.map((job) => [job.id, job.first.slice(0, 10), job.shown.slice(0, 10)]), [["2", "2026-03-02", "2026-12-10"]]);
});

test("a job posted more than once: closed posts count, other places, boards and copies do not", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE companies (id TEXT, slug TEXT, name TEXT, domain TEXT); CREATE TABLE jobs (company_id TEXT, title TEXT, location TEXT, provider TEXT, source_id TEXT, external_id TEXT, status TEXT, published_at TEXT, first_seen_at TEXT, last_verified_at TEXT, posting_kind TEXT)");
  db.exec("INSERT INTO companies VALUES ('a', 'northwind', 'Northwind', 'northwind.example'), ('b', 'contoso', 'Contoso', 'contoso.example')");
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  let id = 0;
  const add = (company: string, title: string, days: number, over: { place?: string; provider?: string; source?: string; status?: string; checked?: number } = {}) =>
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'role')").run(company, title, over.place ?? "Austin", over.provider ?? "ashby", over.source ?? "ashby:x", String(id += 1), over.status ?? "verified_open", ago(days), ago(days), ago(over.checked ?? 0));
  const closed = { status: "verified_closed" };
  add("a", "Seller", 12, closed); add("a", "seller ", 2); add("a", "Seller", 2); add("a", "Seller", 2, { place: "Toronto" }); add("a", "Seller", 200, closed);
  add("a", "Engineer", 10, closed); add("a", "Engineer", 1);
  add("b", "Gone", 9, closed); add("b", "Gone", 3, closed);
  add("b", "Moved", 9, { ...closed, source: "lever:x", provider: "lever" }); add("b", "Moved", 3);
  add("b", "Copy", 9, { provider: "yc" }); add("b", "Copy", 3, { provider: "yc" });
  add("b", "Old read", 9, { source: "ashby:old", checked: 7 }); add("b", "Old read", 3, { source: "ashby:old", checked: 7 });
  add("b", "Gone since", 9, { checked: 1 }); add("b", "Gone since", 3);
  add("b", "Twins", 5); add("b", "Twins", 5);
  const groups = db.prepare(postGroupsSql("1 = 1")).all().map((group) => ({ ...group, dates: JSON.parse(String(group.dates)) })) as unknown as PostGroup[];
  const data = postedAgain(groups);
  assert.equal(data.total, 3, "Seller in Austin, Engineer, Twins");
  assert.deepEqual(data.jobs.map((job) => [job.title, job.count, job.topCount]), [["Seller", 3, 2]]);
  assert.deepEqual(data.companies.map((row) => [row.slug, row.jobs, row.days, row.last]), [["northwind", 2, 2, ago(1).slice(0, 10)]]);
  const group = (slug: string, title: string, dates: string[]): PostGroup => ({ slug, title, dates, company: slug, domain: "", place: "" });
  const order = postedAgain([
    ...["a", "b", "c"].map((title) => group("one-day", title, ["2026-12-01", "2026-12-24"])),
    group("many-days", "a", ["2026-12-01", "2026-12-08"]), group("many-days", "b", ["2026-12-01", "2026-12-15"]),
  ]);
  assert.deepEqual(order.companies.map((row) => [row.slug, row.days]), [["many-days", 2], ["one-day", 1]], "one-day cases come last");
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
  add("stale", "seven.example", "https://seven.example/7", null, "verified_open", 5);
  add("empty", "", "https://six.example/6", "Text");
  const own = db.prepare(`SELECT c.id FROM companies c WHERE ${ownBoardSql("c.id", "c.domain")}`).all().map((item) => item.id);
  assert.deepEqual(own, ["link", "text"]);
});
