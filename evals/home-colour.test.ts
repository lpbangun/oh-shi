import assert from "node:assert/strict";
import test from "node:test";
import { oldAsNew, type OldAsNewRow } from "../lib/home/old-as-new";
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

test("old jobs with a new date: counts, automatic days apart, one example for each company", () => {
  const row = (id: string, over: Partial<OldAsNewRow> = {}): OldAsNewRow => ({ id, title: `Role ${id}`, location: "Remote", company: "Northwind", slug: "northwind", domain: null, published: "2026-05-01", seen: "2026-06-01", updated: "2026-12-07", ...over });
  const bulk = { company: "Contoso", slug: "contoso" };
  const data = oldAsNew([
    row("1"), row("2", { updated: "2026-12-10" }), row("3", { updated: "2026-05-20" }), row("4", { updated: null }),
    ...["5", "6", "7", "8", "9"].map((id) => row(id, bulk)),
    ...["10", "11", "12"].map((id) => row(id, { title: "Account Executive", updated: null })),
  ]);
  assert.deepEqual([data.open, data.redated, data.companies, data.bulk], [12, 7, 2, 5]);
  assert.deepEqual(data.examples.map((item) => [item.id, item.days]), [["2", 223]]);
  assert.deepEqual(data.same.map((item) => [item.title, item.count]), [["Account Executive", 3]]);
});
