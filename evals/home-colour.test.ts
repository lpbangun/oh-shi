import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { nameOnly, oldAsNew, type OldAsNewRow } from "../lib/home/old-as-new";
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

test("an unposted company keeps all its roles and counts the hidden ones, and comes first", () => {
  const [hidden] = signalCompanies([statement({ unpostedRoles: ["Engineer"] })], true);
  assert.deepEqual([hidden.roles, hidden.hidden], [["Engineer", "Head of Design"], 1]);
  const [general] = signalCompanies([statement({ id: "7541188948400963585", companyName: "Contoso", roles: [] })], false);
  assert.deepEqual(deckOrder([hidden], [general]).map((item) => item.company), ["Northwind", "Contoso"]);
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

test("jobs with a newer date: counts, automatic days apart, repeated posts with their dates", () => {
  const row = (id: string, over: Partial<OldAsNewRow> = {}): OldAsNewRow => ({ id, title: `Role ${id}`, location: "Remote", company: "Northwind", slug: "northwind", domain: "northwind.example", published: "2026-05-01", seen: "2026-06-01", updated: "2026-12-07", ...over });
  const other = { company: "Contoso", slug: "contoso" };
  const data = oldAsNew([
    row("1"), row("2", { updated: "2026-12-10" }), row("3", { updated: "2026-05-20" }), row("4", { updated: null }), row("5", { updated: "2026-12-11" }),
    ...["6", "7", "8", "9", "10"].map((id) => row(id, other)),
    row("11", { title: "Account Executive", updated: null }), row("12", { title: "account executive ", updated: null, published: "2026-07-02" }), row("13", { title: "Account Executive", updated: null, published: null }),
    row("14", { title: "Account Executive", updated: null, location: "Toronto" }),
  ]);
  assert.deepEqual([data.open, data.redated, data.bulk, data.repeated], [14, 8, 5, 1]);
  assert.deepEqual(data.companies.map((item) => [item.slug, item.count, item.open]), [["northwind", 3, 9]]);
  assert.deepEqual(data.same.map((item) => [item.title, item.count, item.from.slice(0, 10), item.to.slice(0, 10)]), [["Account Executive", 3, "2026-05-01", "2026-06-01"]]);
  const hidden = nameOnly(data, new Set());
  assert.deepEqual([hidden.companies, hidden.same, hidden.redated], [[], [], 8], "an unproven board is counted, not named");
  assert.equal(nameOnly(data, new Set(["northwind"])).same.length, 1);
});

test("a company is named only when its web domain is in its own job posts", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE companies (id TEXT, domain TEXT); CREATE TABLE jobs (company_id TEXT, status TEXT, canonical_url TEXT, description TEXT)");
  const add = (id: string, domain: string, url: string, text: string | null, status = "verified_open") => {
    db.prepare("INSERT INTO companies VALUES (?, ?)").run(id, domain);
    db.prepare("INSERT INTO jobs VALUES (?, ?, ?, ?)").run(id, status, url, text);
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
