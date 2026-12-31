import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { groupByCompany, pickWindow, type NewPostingRow } from "../lib/home/new-postings-pick";
import { byCompany, MAX_PEOPLE, pickStatements } from "../lib/home/people-hiring-pick";
import { linkedInEmbed } from "../app/home/PostView";
import { checkBoard, compareWithPage, findCompanySite, wrongCompany } from "../lib/people/board";
import { LINKEDIN_QUERIES, LINKEDIN_SEARCH, followQueries, hasNextPage, linkedInSearchError, mayBeHiringOnLinkedIn, parseLinkedInSearch, pointsToJob } from "../lib/people/linkedin";
import { daysSinceScan, isSlowDay, quietDays, scanRests } from "../lib/people/season";
import { checkBeforePublish, cleanName, companyIsNamed, compareWithBoard, hasNoFixedPay, isOpenAnywhere, notAPaidJob, labelStatements, limitUnposted, mayBeHiring, openXQueries, placeInPost, poolQueries, QUERY_LIMIT, posterKind, roleOnBoard, saysUsOrCanada, toStatement, whyLeftOut } from "../lib/people/scan";
import { PEOPLE_SCHEMA_STATEMENTS } from "../lib/people/schema-sql";
import { deletePerson, expirePosts, hidePerson, pausePerson, persistPool, persistStatements, readPool, readStatements, reviewStatements, validateStatement, type HiringStatement } from "../lib/people/store";
import { domainsFromEvidence } from "../lib/radar/domain-resolve";
import { memoryLlmCache, type LlmDeps } from "../lib/radar/llm";
import { memorySpendLedger } from "../lib/radar/spend";
import { accountIn, isPublicSource } from "../lib/people/links";
import { listRecentRaises, persistRaises, persistXPosts, recentXSignals } from "../lib/radar/store";
import type { XPost } from "../lib/radar/x-signals";
import { tregCall, tregConfigFromEnv } from "../lib/radar/treg";

const now = new Date("2026-12-22T12:00:00Z");
const statement = (over: Partial<HiringStatement> = {}): HiringStatement => ({
  id: "2130000000000000001", url: "https://x.com/ann/status/2130000000000000001", personName: "Ann Lee", personHandle: "ann",
  personTitle: "CEO", companyName: "Northwind", companyDomain: null, roles: ["Head of Design"], unpostedRoles: [], contact: "dm",
  postedAt: "2026-12-20T10:00:00.000Z", boardStatus: "unknown", boardUrl: null, boardRoleCount: null, boardCheckedAt: null, ...over,
});
const post = (over: Partial<XPost> = {}): XPost => ({
  id: "1", url: "https://x.com/ann/status/1", text: "We're hiring a Head of Design. DM me", authorHandle: "ann", authorName: "Ann Lee",
  authorBio: "CEO @northwind", authorWebsite: null, postedAt: "2026-12-20T10:00:00.000Z", links: [], isReply: false, ...over,
});
/** An LLM that gives the same JSON to every call; null = every call fails. */
const llm = (reply: unknown): LlmDeps => ({
  config: { baseUrl: "https://llm.example", apiKey: "k", models: { fast: "m", smart: "m" }, backups: [], monthlyBudgetUsd: 1, priceInPerM: 0, priceOutPerM: 0, userAgent: "t", reasoningEffort: "none", reasoningTokenBudget: 0 },
  cache: memoryLlmCache(), ledger: memorySpendLedger(),
  fetcher: (async () => reply === null ? new Response("{}", { status: 400 }) : Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }], usage: {} })) as typeof fetch,
});

test("pool queries hold every person once, 10 at most, inside X's query limit", () => {
  const handles = Array.from({ length: 744 }, (_, index) => `person_name_${String(index).padStart(3, "0")}`);
  const queries = poolQueries([...handles, "@Person_Name_000", "bad handle"], "2026-12-20");
  assert.ok(queries.every((query) => query.length <= QUERY_LIMIT));
  const found = queries.flatMap((query) => [...query.matchAll(/from:(\w+)/g)].map((match) => match[1]));
  assert.deepEqual(found, handles);
  assert.ok(queries.length <= 120, `${queries.length} searches must fit the free allowance`);
});

test("free rules keep hiring posts and drop replies and small talk", () => {
  assert.ok(mayBeHiring(post()));
  assert.ok(mayBeHiring(post({ text: "Looking for someone to help manage socials" })));
  assert.ok(!mayBeHiring(post({ text: "What a sunset" })));
  assert.ok(!mayBeHiring(post({ isReply: true })));
});

test("the first reader drops only what it is sure about", async () => {
  const row = (id: string, over = {}) => ({ id, hiring: true, is_person: true, company: "Northwind", title: "CEO", roles: ["Head of Design"], contact: "dm", country: "US", confidence: 90, ...over });
  const ids = ["1", "2", "3", "4", "5", "6", "7"];
  const { labels, failed } = await labelStatements(ids.map((id) => post({ id })), llm({ posts: [
    row("1"), row("2", { is_person: false }), row("3", { country: "GB" }), row("4", { confidence: 40 }), row("5", { company: null }), row("6", { hiring: false }), row("7", { hiring: false, confidence: 50 }), row("99"),
  ] }));
  assert.deepEqual([...labels.keys()], ["1", "4", "7"], "a doubtful post goes to the strict check");
  assert.deepEqual(failed, []);
  assert.deepEqual((await labelStatements([post()], llm(null))).failed, ["1"], "a failed call is reported, so the post is read again tomorrow");
});

test("posts that got no answer are asked again, in smaller groups", async () => {
  const sizes: number[] = [];
  const deps = llm(null);
  deps.fetcher = (async (_url: string, init: RequestInit) => {
    const asked = JSON.parse(JSON.parse(String(init.body)).messages[1].content).posts as Array<{ id: string }>;
    sizes.push(asked.length);
    if (asked.length > 5) return Response.json({ choices: [{ message: { content: "" }, finish_reason: "length" }], usage: {} });
    return Response.json({ choices: [{ message: { content: JSON.stringify({ posts: asked.map(({ id }) => ({ id, hiring: true, company: "Northwind", roles: [], confidence: 90 })) }) }, finish_reason: "stop" }], usage: {} });
  }) as typeof fetch;
  const { labels, failed } = await labelStatements(Array.from({ length: 12 }, (_, index) => post({ id: String(index) })), deps);
  assert.deepEqual(sizes, [10, 2, 4, 4, 2]);
  assert.equal(labels.size, 12);
  assert.deepEqual(failed, []);
});

test("holidays, slow seasons and weekends do not count as silence, other days do", () => {
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  const slow = ["2026-12-20", "2026-12-31", "2027-01-03", "2026-11-25", "2026-11-29", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25"];
  for (const day of slow) assert.ok(isSlowDay(at(day)), day);
  for (const day of ["2026-12-18", "2027-01-04", "2026-11-24", "2026-11-30", "2027-05-24", "2027-07-15"]) assert.ok(!isSlowDay(at(day)), day);
  assert.equal(quietDays(at("2026-12-21"), at("2027-01-02")), 0);
  assert.equal(quietDays(at("2026-12-21"), at("2027-01-08")), 4.5);
  assert.equal(quietDays(at("2027-07-16"), at("2027-07-19")), 1, "a weekend does not count");
});

test("the check before publishing needs a named company, a yes on each point and a true quote", async () => {
  const label = (company = "Northwind") => ({ id: "1", company, title: "CEO", place: null, country: null, roles: ["Head of Design"], contact: "dm" as const, confidence: 90 });
  const answer = (over = {}) => ({ items: [{ id: "1", own_company: true, open_now: true, company_type: "startup", elsewhere: false, poster: "founder", asks: "dm", own_words: true, large_company: false, quote: "We’re hiring a Head of Design.", ...over }] });
  const check = async (reply: unknown, company?: string) => checkBeforePublish([{ post: post(), label: label(company) }], llm(reply));
  const reason = async (over: object) => (await check(answer(over))).checks.get("1");

  assert.deepEqual(await reason({}), { publish: true, reason: "ok", poster: "founder", asks: "dm", ownWords: true, large: false });
  assert.equal((await reason({ asks: "phone" }))!.asks, null);
  assert.equal((await reason({ own_company: false }))!.publish, false);
  assert.equal((await reason({ open_now: "true" }))!.publish, false, "only a clear yes counts");
  assert.equal((await reason({ company_type: "agency" }))!.reason, "company is agency");
  assert.equal((await reason({ elsewhere: true }))!.publish, false);
  assert.equal((await reason({ quote: "We are hiring ten engineers" }))!.reason, "quote is not in the post");
  assert.equal((await check(answer(), "Contoso")).checks.get("1")!.reason, "company not named", "a company that the AI made up is refused before the AI is asked");
  const none = await check(null);
  assert.deepEqual([none.checks.size, none.failed], [0, ["1"]], "no answer: nothing is published and the post is read again");
  assert.ok(companyIsNamed("North Wind, Inc.", post()) && !companyIsNamed("X", post()));
});

test("work with no fixed pay is not a job, normal sales pay is", () => {
  const says = (text: string) => hasNoFixedPay({ ...post(), text });
  for (const text of ["This role is 100% commission + equity over time.", "Commission-only to start.", "Straight commission.", "Equity-only until we raise.", "Equity and future compensation subject to funding.", "An unpaid internship."]) assert.ok(says(text), text);
  for (const text of ["Base of $100K, uncapped commission and equity.", "50% base, 50% commission.", "Salary $120K. We just closed our funding round.", "We never ask for unpaid trials."]) assert.ok(!says(text), text);
});

test("a commission role with no word of fixed pay and a co-founder search are no jobs, sales with base pay is", () => {
  assert.equal(notAPaidJob(["US commission sales rep"], "Become a rep. Earn on each deal that you close."), "no fixed pay");
  assert.equal(notAPaidJob(["Remote cold caller", "Closer"], "Remote team, flexible hours."), null, "one role is not a commission role by its name");
  assert.equal(notAPaidJob(["Closer"], "Remote team, flexible hours."), "no fixed pay");
  assert.equal(notAPaidJob(["Commission sales rep"], "Base of $60K plus commission."), null);
  assert.equal(notAPaidJob(["Commissioned account executive"], "$25 an hour and commission on top."), null);
  assert.equal(notAPaidJob(["Account Executive"], "Uncapped commission."), null, "a normal sales title stays");
  assert.equal(notAPaidJob(["Technical Co-Founder", "Strategic Partner"], "Looking for a builder."), "co-founder search");
  assert.equal(notAPaidJob(["Cofounder"], ""), "co-founder search");
  assert.equal(notAPaidJob(["Technical Co-Founder", "Founding Engineer"], ""), null, "a post that also names a job stays");
  assert.equal(notAPaidJob(["Partner Growth Manager"], ""), null);
  assert.equal(notAPaidJob([], "commission"), null);
});

test("only a contact that can help is kept, and each other post has a reason", () => {
  const why = (over: object = {}, check: object = {}, context: object = {}) => whyLeftOut(statement({ boardStatus: "posted", roles: ["Head of Design"], contact: "dm", ...over }),
    { poster: "founder", ownWords: true, large: false, ...check }, { postsThisWeek: 1, onlyWayIsPerson: false, ...context });
  const unposted = { boardStatus: "unposted" as const, unpostedRoles: ["Head of Design"] };
  assert.equal(why(), null, "a listed role is no reason to leave a founder out");
  assert.equal(why({}, { poster: "manager" }), null);
  assert.equal(why(unposted, { poster: "recruiter" }), "recruiter");
  assert.equal(why({ roles: [], contact: null }), "no clear role");
  assert.equal(why({ roles: [] }), null, "\"we have many openings, write to me\" from a founder helps");
  assert.equal(why({ roles: [], contact: null, boardRoleCount: 12 }), null, "the board shows that the openings are real");
  assert.equal(why({ ...unposted, roles: [] }, { poster: "other" }), "no clear role");
  assert.equal(why({}, { ownWords: false }), "no own words");
  assert.equal(why({}, { poster: "manager" }, { postsThisWeek: 4 }), "many job posts");
  assert.equal(why({}, { poster: "other" }), "poster does not run the team");
  assert.equal(why(unposted, { poster: "other" }), null, "a colleague can refer to a role that has no posting");
  assert.equal(why({ contact: "form" }), null, "the founder is the right person, asked for or not");
  assert.equal(why({ contact: "form", replies: 80 }), "asks for no contact, many replies");
  assert.equal(why({ ...unposted, contact: "form" }), null);
  assert.equal(why({ contact: null }, {}, { onlyWayIsPerson: true }), null);
  assert.equal(why({ contact: null, boardRoleCount: 80 }, {}, { onlyWayIsPerson: true }), "large company, asks for no contact");
  assert.equal(why({ boardRoleCount: 80 }), null);
});

test("a clear job title decides who the poster is, before the AI", () => {
  assert.deepEqual([["Co-Founder & CTO", "other"], ["Talent Partner", "manager"], ["Founder\u2019s associate", "other"], ["VP Sales", "manager"], [null, "boss"]].map(([title, answer]) => posterKind(title, answer)),
    ["founder", "recruiter", "other", "manager", "other"]);
});

test("a role is matched to board titles by its words", () => {
  assert.ok(roleOnBoard("security engineers", ["Security Engineer, Cloud"]));
  assert.ok(roleOnBoard("Head of Marketing", ["Head of Marketing"]));
  assert.ok(!roleOnBoard("Head of Marketing", ["Head of Design", "Marketing Manager"]));
});

test("unposted needs a complete board and a clear no from the LLM", async () => {
  const titles = ["Founding Social Growth Lead"];
  assert.deepEqual(await compareWithBoard(["Social media person"], titles, llm({ roles: { "Social media person": true } })), { status: "posted", unposted: [] });
  assert.deepEqual(await compareWithBoard(["Fractional CFO"], titles, llm({ roles: { "Fractional CFO": false } })), { status: "unposted", unposted: ["Fractional CFO"] });
  assert.equal((await compareWithBoard(["Fractional CFO"], titles, llm(null))).status, "unknown", "no answer is never unposted");
  assert.equal((await compareWithBoard([], [], llm(null))).status, "unknown", "a general statement is never unposted");
});

test("the board must be linked by the person or by the company's own site", async () => {
  const site = (html: string): typeof fetch => (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === "/robots.txt") return new Response("", { status: 404 });
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [{ id: "a", title: "Account Executive", jobUrl: "https://jobs.ashbyhq.com/northwind/a", location: "New York", isListed: true, publishedAt: "2026-12-01T00:00:00Z" }] });
    if (url.hostname === "northwind.com" && url.pathname === "/") return new Response(html, { headers: { "content-type": "text/html" } });
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const evidence = { bio: "CEO @northwindhq", text: "We're hiring a Head of Design" };
  const deps = (html: string) => ({ fetcher: site(html), llm: llm({ roles: { "Head of Design": false } }), now });

  const sameName = await checkBoard(statement(), evidence, deps(`<html><head><title>Northwind</title></head><a href="https://jobs.ashbyhq.com/northwind">Jobs</a></html>`));
  assert.equal(sameName.boardStatus, "unknown", "a site with the same name but no link to the person's company account is not accepted");
  assert.equal(sameName.companyDomain, null);

  const own = await checkBoard(statement(), evidence, deps(`<html><head><title>Northwind</title></head><a href="https://x.com/northwindhq">X</a><a href="https://jobs.ashbyhq.com/northwind">Jobs</a></html>`));
  assert.equal(own.companyDomain, "northwind.com");
  assert.equal(own.boardStatus, "unposted");
  assert.deepEqual(own.unpostedRoles, ["Head of Design"]);
  assert.equal(own.boardRoleCount, 1);
});

test("a site found by name alone needs the AI to confirm it, and an email address at the company needs no more", async () => {
  const page = `<html><head><title>Northwind</title><meta name="description" content="Freight software"></head><a href="https://jobs.ashbyhq.com/northwind">Jobs</a></html>`;
  const site = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === "api.ashbyhq.com") return Response.json({ jobs: [{ id: "1", title: "Backend Engineer", jobUrl: "https://jobs.ashbyhq.com/northwind/1", isListed: true, location: "New York", descriptionPlain: "x" }] });
    return url.hostname === "northwind.com" ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const check = (reply: unknown, text: string) => checkBoard(statement(), { bio: "CEO", text: "", post: text }, { fetcher: site, llm: llm(reply), now });

  assert.equal((await check({ domain: null, roles: { "Head of Design": false } }, "We build freight software and hire a Head of Design")).companyDomain, null, "a doubt gives no site");
  assert.equal((await check({ domain: "other.com", roles: {} }, "We hire")).companyDomain, null, "a site that we did not read is refused");
  const confirmed = await check({ domain: "northwind.com", roles: { "Head of Design": false } }, "We build freight software and hire a Head of Design");
  assert.equal(confirmed.companyDomain, "northwind.com");
  assert.equal(confirmed.boardStatus, "unposted");
  assert.equal((await check(null, "Head of Design wanted. ann@northwind.com")).companyDomain, "northwind.com");
});

test("companies outside the US and Canada, listed companies and unknown countries stay out", async () => {
  const facts = (country: string | null, stockListed = false) => ({ sameCompany: true, country, stockListed });
  const site = (domain: string | null, says: ReturnType<typeof facts> | null) => ({ domain, links: [], facts: says });
  assert.equal(wrongCompany(site("northwind.com", facts("US")), false), null);
  assert.equal(wrongCompany(site("northwind.com", facts("IN")), false), "outside the US and Canada");
  assert.equal(wrongCompany(site("northwind.com", facts("IN")), true), null, "the post names a job in the US or Canada");
  assert.equal(wrongCompany(site("northwind.in", facts(null)), false), "outside the US and Canada");
  assert.equal(wrongCompany(site("northwind.ai", facts(null)), false), null, "an unknown country alone does not remove a good post");
  assert.match(wrongCompany(site("northwind.ai", facts(null)), false, true) || "", /any country/);
  assert.equal(wrongCompany(site(null, null), true), null);
  assert.equal(wrongCompany(site("northwind.com", facts("US", true)), true), "company is public");
  assert.ok(saysUsOrCanada(post({ text: "We're hiring in Toronto" }), null) && saysUsOrCanada(post(), "US") && !saysUsOrCanada(post(), null));
  assert.ok(companyIsNamed("nw@", post({ text: "I built nw@. We're hiring" })), "a company name can hold an @");
  assert.ok(isOpenAnywhere(post({ text: "Open to any country" })) && !isOpenAnywhere(post({ text: "Remote" })));
  assert.deepEqual(domainsFromEvidence(["https://north.wind/jobs/"], "NORTHWIND"), ["north.wind"], "the name can use the ending of the address");

  const page = (async () => new Response("<title>Northwind</title><p>India's freight marketplace</p>", { headers: { "content-type": "text/html" } })) as typeof fetch;
  const read = (reply: object) => findCompanySite(statement({ companyDomain: "northwind.com" }), { bio: "CEO", text: "", post: "We hire" }, { fetcher: page, llm: llm(reply), now });
  assert.equal((await read({ same_company: true, country: "in" })).facts?.country, "IN");
  assert.equal((await read({ same_company: false, country: "US" })).domain, null, "the site of another company with the same name is dropped");
});

test("a careers page denies a role only when it lists all of its openings", async () => {
  const page = (reply: object, roles = ["Head of Design"], text = "Open roles: Backend Engineer") => compareWithPage(roles, text, llm(reply));
  assert.deepEqual(await page({ lists: true, complete: true, roles: { "Head of Design": false } }), { status: "unposted", unposted: ["Head of Design"] });
  assert.equal(await page({ lists: true, complete: false, roles: { "Head of Design": false } }), null, "a page with a 'view all' button");
  assert.equal(await page({ lists: false, complete: true, roles: { "Head of Design": false } }), null, "a culture page is no job board");
  assert.equal(await page({ lists: true, complete: true, roles: { "Head of Design": false } }, ["Head of Design"], "x".repeat(20_000)), null, "a page that was cut");
  assert.deepEqual(await page({ lists: true, complete: false, roles: { "Head of Design": true } }), { status: "posted", unposted: [] });
  assert.equal(await page({ lists: true, complete: true, roles: {} }, []), null, "a general statement is never unposted");
});

test("a free web search finds a site with another address, and the browser reads its careers page", async () => {
  const site = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return url.hostname === "nw-freight.com" && url.pathname === "/" ? new Response(`<html><head><title>Northwind | Freight software</title></head></html>`, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const reply = { domain: "nw-freight.com", lists: true, complete: true, roles: { "Head of Design": false } };
  const checked = await checkBoard(statement(), { bio: "CEO", text: "", post: "We build freight software and hire a Head of Design" }, {
    fetcher: site, llm: llm(reply), now, search: async () => [{ url: "https://www.linkedin.com/company/northwind" }, { url: "https://nw-freight.com/" }],
    readCareers: async (url) => ({ url: `${url}careers`, text: "Open roles: Backend Engineer" }),
  });
  assert.equal(checked.companyDomain, "nw-freight.com");
  assert.equal(checked.boardStatus, "unposted");
  assert.equal(checked.boardUrl, "https://nw-freight.com/careers");
  assert.equal(typeof validateStatement(checked), "object");
});

test("the broad X searches are different, short enough and leave out replies", () => {
  const queries = openXQueries("2026-12-20");
  assert.equal(new Set(queries).size, queries.length);
  for (const query of queries) assert.ok(query.length <= QUERY_LIMIT && query.endsWith("-filter:replies -filter:retweets since:2026-12-20"), query);
});

test("statements are validated", () => {
  assert.equal(typeof validateStatement(statement()), "object");
  assert.equal(validateStatement(statement({ url: "javascript:alert(1)" })), "url");
  assert.equal(validateStatement(statement({ boardUrl: "http://a.example" })), "boardUrl");
  assert.equal(validateStatement(statement({ boardStatus: "unposted" })), "unpostedRoles");
});

test("names lose emoji and slogans", () => {
  assert.equal(cleanName("Ann Lee 🚀 | hiring"), "Ann Lee");
  assert.equal(cleanName("Nora McTest."), "Nora McTest");
});

test("the place of a role must stand in the post", () => {
  assert.equal(placeInPost("New York", "Head of Design in new york. DM me"), "New York");
  assert.equal(placeInPost("Boston", "Head of Design in New York"), null);
  assert.equal(placeInPost("null", "null"), null);
});

test("a LinkedIn post opens in LinkedIn's own frame", () => {
  assert.equal(linkedInEmbed("https://www.linkedin.com/posts/ann-lee_hiring-activity-7541211460715257857-c_ui"), "https://www.linkedin.com/embed/feed/update/urn:li:activity:7541211460715257857");
  assert.equal(linkedInEmbed("https://www.linkedin.com/feed/update/urn:li:share:7541211460715257857"), "https://www.linkedin.com/embed/feed/update/urn:li:share:7541211460715257857");
  assert.equal(linkedInEmbed("https://x.com/ann/status/1"), null);
});

test("one row per person and company, a named role before a general post, and the newest post first", () => {
  const rows = [
    statement({ id: "10001", roles: [], postedAt: "2026-12-21T00:00:00.000Z" }),
    statement({ id: "10002", postedAt: "2026-12-17T00:00:00.000Z" }),
    statement({ id: "10003", personHandle: "bo", companyName: "Orbit", boardStatus: "unposted", unpostedRoles: ["Head of Design"], postedAt: "2026-12-10T00:00:00.000Z" }),
    statement({ id: "10004", personHandle: "cy", roles: [] }), statement({ id: "10005", personHandle: "di", roles: [] }),
  ];
  const picked = pickStatements(rows).map((row) => row.id);
  assert.equal(picked.at(-1), "10003", "the oldest post is last, also when its role is on no board");
  assert.ok(picked.includes("10002") && !picked.includes("10001"));
  assert.equal(picked.length, 3, "at most two people per company");
  assert.deepEqual(byCompany(pickStatements(rows)).map((group) => group.length), [2, 1], "people from one company share an item");
});

test("new jobs: one group per company, offices merged, and the shortest window with enough companies", () => {
  const job = (id: string, slug: string, title: string, hours: number, location = "Austin"): NewPostingRow => ({
    id, slug, company: slug, title, location, pay: "", domain: "", stage: "", family: "GTM", remote: false, publishedAt: new Date(now.getTime() - hours * 3_600_000).toISOString(),
  });
  const rows = [job("1", "big", "Marketer", 5), job("2", "big", "Marketer", 6, "Denver"), job("3", "two", "Engineer", 9), job("4", "two", "Lawyer", 8), job("5", "new", "Designer", 1)];
  const groups = groupByCompany(rows);
  assert.deepEqual(groups.map((group) => group.slug), ["two", "new", "big"], "different roles count, the same role in more offices does not");
  assert.deepEqual([groups[2].count, groups[2].roles.length, groups[2].roles[0].locations], [2, 1, ["Austin", "Denver"]]);

  const older = Array.from({ length: 8 }, (_, index) => job(`o${index}`, `co${index}`, "Engineer", 30));
  assert.equal(pickWindow([...rows, ...older], now).days, 2);
  assert.equal(pickWindow([...rows, ...older.map((row) => ({ ...row, publishedAt: rows[0].publishedAt }))], now).days, 1);
  assert.equal(pickWindow(rows, now).days, 7, "too few companies: the longest window, and the heading says so");
});

test("storage: 14-day window, one-way board status, hidden and deleted people", async () => {
  const migration = (await Promise.all(["0020_people_hiring", "0021_people_removed", "0032_hiring_post_text", "0031_hiring_review", "0035_hiring_post_place", "0037_hiring_post_contact"].map((name) => readFile(`drizzle/${name}.sql`, "utf8")))).join("\n");
  for (const sql of PEOPLE_SCHEMA_STATEMENTS) assert.ok(migration.includes(sql));
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "people" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    const unposted = statement({ boardStatus: "unposted", unpostedRoles: ["Head of Design"], boardRoleCount: 7, place: "New York" });
    await persistPool(db, [{ handle: "ann", name: "Ann Lee", bio: "" }, { handle: "Bo", name: "Bo", bio: "" }]);
    await persistStatements(db, [unposted, statement({ id: "10002", postedAt: "2026-12-08T11:59:00.000Z" })]);
    const read = async () => readStatements(db, 14, now);
    assert.deepEqual((await read()).map((row) => row.id), [unposted.id], "older than 14 days is never returned");

    await persistStatements(db, [statement()]);
    assert.equal((await read())[0].boardStatus, "unposted", "an unreadable board changes nothing");
    assert.equal((await read())[0].place, "New York", "the place stays when a later check brings none");
    await persistStatements(db, [statement({ boardStatus: "posted" })]);
    assert.equal((await read())[0].boardStatus, "posted");
    assert.deepEqual((await read())[0].unpostedRoles, []);
    await persistStatements(db, [unposted]);
    assert.equal((await read())[0].boardStatus, "posted", "a role that left the board is not unposted");

    await hidePerson(db, "@Ann");
    assert.deepEqual(await read(), []);
    assert.deepEqual((await readPool(db)).map((person) => person.handle), ["bo"]);
    await persistPool(db, [{ handle: "ann", name: "Ann Lee", bio: "" }]);
    await persistStatements(db, [statement({ id: "10003" })]);
    assert.deepEqual(await read(), [], "a new import does not bring a hidden person back");

    await persistStatements(db, [statement({ id: "10004", personHandle: "Bo", personName: "Bo Ray" }), statement({ id: "10005", url: "https://x.com/cy/status/10005", personHandle: "cy", personName: "Cy" })]);
    assert.deepEqual(await deletePerson(db, "@BO"), { statements: 1, pool: 1, signals: 0 });
    assert.deepEqual(await deletePerson(db, "ann"), { statements: 3, pool: 1, signals: 0 }, "a hidden person can be deleted");
    await persistPool(db, [{ handle: "Bo", name: "Bo Ray", bio: "" }, { handle: "cy", name: "Cy", bio: "" }]);
    await persistStatements(db, [statement({ id: "10004", personHandle: "Bo", personName: "Bo Ray" }), statement({ id: "10006", personHandle: "BO", personName: "Bo Ray" })]);
    assert.deepEqual((await readPool(db)).map((person) => person.handle), ["cy"], "a deleted person stays out of the pool, others still import");
    assert.deepEqual((await read()).map((row) => row.id), ["10005"]);
    const kept = JSON.stringify([await db.prepare("SELECT * FROM people_removed").all(), await db.prepare("SELECT * FROM people_pool").all(), await db.prepare("SELECT * FROM hiring_statements").all(), await db.prepare("SELECT * FROM hiring_post_place").all(), await db.prepare("SELECT * FROM hiring_post_contact").all()].map((result) => result.results));
    assert.ok(!/bo ray|"bo"|ann/i.test(kept), "no name or handle of a deleted person stays");
  } finally { await mf.dispose(); }
});

test("X signals: removal covers them, and after 14 days the person is gone but the company stays", async () => {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "signals" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    const signal = (id: string, authorHandle: string, postedAt = "2026-12-20T10:00:00.000Z") => ({
      post: post({ id, authorHandle, postedAt, url: `https://x.com/${authorHandle}/status/${id}` }), companyDomain: "northwind.ai", jobLinks: [],
      label: { kind: "hiring", companyName: "Northwind", roles: ["Head of Design"], classifier: "rules", confidence: 90 } as unknown as Parameters<typeof persistXPosts>[1][number]["label"],
    });
    const stored = async () => (await db.prepare("SELECT id FROM x_posts ORDER BY id").all<{ id: string }>()).results.map((row) => row.id);
    await persistXPosts(db, [signal("1", "Ann"), signal("2", "Bo"), signal("3", "cy"), signal("4", "Dee", "2026-12-08T11:59:00.000Z")]);
    assert.deepEqual(await recentXSignals(db, { limit: 10, now }), [], "a post that the site does not show names nobody");
    assert.equal((await deletePerson(db, "@ann")).signals, 1);
    await persistXPosts(db, [signal("1", "Ann"), signal("5", "ANN")]);
    assert.deepEqual(await stored(), ["2", "3", "4"], "a deleted person does not come back");

    await persistStatements(db, [statement({ id: "10007", personHandle: "Dee", personName: "Dee Fox", postedAt: "2026-12-08T11:59:00.000Z", place: "Austin", poster: "founder" }), statement({ id: "10008", personHandle: "cy" })]);
    await expirePosts(db, now);
    await expirePosts(db, now);
    const old = [await db.prepare("SELECT * FROM x_posts WHERE posted_at < '2026-12-09'").all(), await db.prepare("SELECT * FROM hiring_statements WHERE posted_at < '2026-12-09'").all(), await db.prepare("SELECT * FROM hiring_post_place").all(), await db.prepare("SELECT * FROM hiring_post_contact").all()].map((result) => result.results);
    assert.equal((await db.prepare("SELECT * FROM x_posts WHERE text<>''").all()).results.length, 0, "the words of a post are never stored");
    assert.deepEqual(old.map((rows) => rows.length), [1, 1, 0, 0]);
    // The new random row id is hex and can hold "dee" by chance, so it is left out of this check.
    const withoutIds = old.map((rows) => rows.map((row) => ({ ...row, id: "" })));
    assert.ok(!/dee|x\.com|10007/i.test(JSON.stringify(withoutIds)), "no name, handle, link or post id stays");
    assert.ok(old.flat().every((row) => /^old-[0-9a-f]+$/.test(String(row.id))), "the old post id is replaced by a new random id");
    assert.ok(old[1][0].company_name === "Northwind" && /Head of Design/.test(String(old[1][0].roles_json)));
    assert.deepEqual((await readStatements(db, 14, now)).map((row) => row.id), ["10008"], "newer posts do not change");
  } finally { await mf.dispose(); }
});

test("agents get the posts of the site, and raises without a person", async () => {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "agents" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    const names = async (companyDomain?: string) => (await recentXSignals(db, { limit: 10, now, companyDomain })).map((row) => "author_handle" in row ? row.author_handle : row.kind);
    await persistXPosts(db, [{ post: post({ id: "7", authorHandle: "Gus", postedAt: "2026-12-20T10:00:00.000Z", url: "https://x.com/Gus/status/7" }), companyDomain: "northwind.ai", jobLinks: [],
      label: { id: "7", kind: "raise", companyName: "Northwind", roles: [], classifier: "llm", confidence: 90 } }]);
    await persistStatements(db, [statement({ id: "10010", personHandle: "bo", companyName: "Fabrikam", companyDomain: "fabrikam.com" })]);
    await persistStatements(db, [statement({ id: "10011", personHandle: "cy", companyName: "Contoso" })], undefined, true);
    assert.deepEqual((await names()).sort(), ["bo", "raise"], "a post that waits for a check is not shown");
    assert.deepEqual(await names("fabrikam.com"), ["bo"]);
    assert.doesNotMatch(JSON.stringify(await recentXSignals(db, { limit: 10, now })), /gus/i);
    await pausePerson(db, "bo");
    assert.deepEqual(await names(), ["raise"]);
    // The site shows MAX_PEOPLE people at most, the newest first. A post after them is not on the site, so agents do not get it either.
    await persistStatements(db, [statement({ id: "10012", personHandle: "di", companyName: "Tailspin", companyDomain: "tailspin.com", roles: [], unpostedRoles: [], contact: null, boardStatus: "unknown", postedAt: "2026-12-16T00:00:00.000Z" })]);
    assert.deepEqual(await names("tailspin.com"), ["di"]);
    await persistStatements(db, Array.from({ length: MAX_PEOPLE }, (_, index) => statement({ id: `2${index + 1000}`, personHandle: `p${index}`, companyName: `Company ${index}`, companyDomain: `c${index}.com` })));
    assert.deepEqual(await names("tailspin.com"), []);
  } finally { await mf.dispose(); }
});

test("the raises never show a link to a post, and forget it later", async () => {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "links" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    await db.batch([
      db.prepare("CREATE TABLE IF NOT EXISTS companies (id TEXT, domain TEXT, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT)"),
      db.prepare("CREATE TABLE IF NOT EXISTS jobs (id TEXT, company_id TEXT, title TEXT, status TEXT, posting_kind TEXT)"),
    ]);
    const raise = (companyName: string, evidenceUrl: string) => ({
      companyName, companyDomain: `${companyName.toLowerCase()}.com`, roundType: "seed", roundInferred: false, amountUsd: 5_000_000, announcedOn: "2026-12-15",
      sourceKind: evidenceUrl.includes("x.com") ? "x" : "news", sourceUrl: evidenceUrl, evidenceUrl, investors: [], industry: null, region: null, country: "US", confidence: 60,
    }) as Parameters<typeof persistRaises>[1][number];
    const list = async () => (await listRecentRaises(db, { days: 30, limit: 10, offset: 0, now })).map((row) => [row.company_name, ...row.evidence]).sort();
    const all = [raise("Contoso", "https://x.com/Ann/status/71"), raise("Fabrikam", "https://news.example/fabrikam"), raise("Fabrikam", "https://twitter.com/ann/status/72"), raise("Tailspin", "https://x.com/ann_b/status/73")];
    await persistRaises(db, all);
    const shown = [["Fabrikam", "https://news.example/fabrikam"]];
    const stored = async () => JSON.stringify((await db.prepare("SELECT * FROM raises").all()).results);
    assert.deepEqual(await list(), shown, "a raise with no public source is not shown");
    await deletePerson(db, "ann");
    await persistRaises(db, all);
    assert.doesNotMatch(await stored(), /ann\/status/i, "a later import does not bring the links back");
    await expirePosts(db, now);
    assert.match(await stored(), /ann_b\/status/, "a new post stays for POST_DAYS");
    await expirePosts(db, new Date("2026-12-31T00:00:00.000Z"));
    await expirePosts(db, new Date("2026-12-31T00:00:00.000Z"));
    assert.doesNotMatch(await stored(), /\/status\//);
    assert.match(await stored(), /Tailspin/, "the fact about the company stays");
    assert.deepEqual(await list(), shown);
  } finally { await mf.dispose(); }
  assert.deepEqual(["https://x.com/Ann/status/1?s=20", "https://www.linkedin.com/posts/ann-lee_hiring-1", "https://www.linkedin.com/in/ann-lee/", "https://x.com/ramp", "https://jobs.mavenrx.com/a", "https://news.example/a"].map(accountIn),
    ["ann", "in/ann-lee", "in/ann-lee", "ramp", null, null]);
  assert.deepEqual(["https://mobile.twitter.com/a/status/1", "https://www.linkedin.com/feed/update/urn:li:activity:1", "https://x.com/i/status/1", "", "https://netflix.com/a", "https://news.example/x.com/a"].map(isPublicSource),
    [false, false, false, false, true, true]);
});

const linkedInPayload = (over: { url?: string; authorUrl?: string; type?: string; content?: string; info?: string; job?: object; links?: string[] } = {}) => {
  const url = over.url || "https://www.linkedin.com/posts/ann-lee_hiring-activity-7541211460715257857-c_ui";
  return {
    output: { posts: [{ url, text: "short", author_name: "Ann Lee", author_url: over.authorUrl || "https://www.linkedin.com/in/ann-lee?miniProfileUrn=x", posted_at: "2026-12-22T18:42:01.168Z" }] },
    raw: { elements: [{ linkedinUrl: url, content: over.content || "We're hiring in San Francisco: marketing and sales. See northwind.ai/careers", contentAttributes: (over.links || []).map((textLink) => ({ textLink })), author: { type: over.type || "profile", info: over.info || "Head of Marketing at Northwind", website: null }, job: over.job }] },
  };
};

test("LinkedIn posts: full text, profile handle and links; no company pages or group posts", () => {
  const [found] = parseLinkedInSearch(linkedInPayload({ links: ["http://tally.so/r/abc", "mailto:ann@northwind.ai"] }));
  assert.equal(found.authorHandle, "in/ann-lee");
  assert.equal(found.id, "7541211460715257857");
  assert.match(found.text, /marketing and sales/);
  assert.deepEqual(found.links, ["https://tally.so/r/abc", "https://northwind.ai/careers"]);
  assert.equal(parseLinkedInSearch(linkedInPayload({ type: "company" })).length, 0);
  assert.equal(parseLinkedInSearch(linkedInPayload({ authorUrl: "https://www.linkedin.com/company/northwind" })).length, 0);
  assert.equal(parseLinkedInSearch(linkedInPayload({ url: "https://www.linkedin.com/feed/update/urn:li:groupPost:8178837-7539330013909716992" })).length, 0);
  assert.equal(parseLinkedInSearch(null).length, 0);
});

test("LinkedIn free rules drop recruiters, job seekers and other countries", () => {
  const keeps = (content: string, info?: string) => mayBeHiringOnLinkedIn(parseLinkedInSearch(linkedInPayload({ content, info }))[0]);
  assert.ok(keeps("I’m hiring two Account Executives. DM me"));
  assert.ok(keeps("We're hiring in Bengaluru and San Francisco"));
  assert.ok(!keeps("We're hiring in Bengaluru"));
  assert.ok(!keeps("I'm partnering with a startup that is hiring a founding engineer"));
  assert.ok(!keeps("Hiring managers, I'm looking for my next role in sales"));
  assert.ok(!keeps("Ten years of marketing in one post"));
});

test("LinkedIn labels keep startups only, with every opening", async () => {
  const [found] = parseLinkedInSearch(linkedInPayload());
  const row = (employer: string) => ({ id: found.id, hiring: true, is_person: true, company: "Northwind", title: "Head of Marketing", roles: ["Marketing", "Sales"], contact: "dm", employer, country: "US", confidence: 90 });
  const label = (await labelStatements([found], llm({ posts: [row("startup")] }), "linkedin")).labels.get(found.id)!;
  assert.deepEqual(label.roles, ["Marketing", "Sales"]);
  const kept = validateStatement(toStatement(found, label, undefined));
  assert.ok(typeof kept !== "string" && kept.personHandle === "in/ann-lee" && kept.url === found.url);
  for (const employer of ["public", "agency", "other"]) assert.equal((await labelStatements([found], llm({ posts: [row(employer)] }), "linkedin")).labels.size, 0);
});

test("a LinkedIn post that links to its job is never unposted", () => {
  const missing = statement({ boardStatus: "unposted", unpostedRoles: ["Head of Design"] });
  const one = (over: Parameters<typeof linkedInPayload>[0]) => parseLinkedInSearch(linkedInPayload(over))[0];
  assert.ok(pointsToJob(one({ job: { title: "Head of Design", subtitle: "Job by Northwind" } })));
  assert.equal(limitUnposted(missing, one({ links: ["https://lnkd.in/abc"] })).boardStatus, "unknown");
  assert.equal(limitUnposted(missing, one({})).boardStatus, "unposted");
  assert.equal(limitUnposted(missing, null).boardStatus, "unknown", "a later check does not know the links");
});

test("review: new statements wait, an approved one shows, a refused one never returns", async () => {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "review" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    const row = (id: string, handle: string) => statement({ id, personHandle: handle, url: `https://www.linkedin.com/posts/a-activity-${id}-x` });
    const rows = [row("10001", "in/ann-lee"), row("10002", "in/bo"), row("10003", "in/cy")];
    const ids = async (held: boolean) => (await readStatements(db, 14, now, held)).map((item) => item.id).sort();
    await persistStatements(db, [rows[0]]);
    await persistStatements(db, rows, undefined, true);
    assert.deepEqual([await ids(false), await ids(true)], [["10001"], ["10002", "10003"]], "a statement that is already public stays public");
    await persistStatements(db, rows);
    assert.deepEqual(await ids(true), ["10002", "10003"], "a later board check does not publish a held statement");
    await reviewStatements(db, ["10002"], ["10003"]);
    await persistStatements(db, rows, undefined, true);
    assert.deepEqual([await ids(false), await ids(true)], [["10001", "10002"], []]);
    await persistStatements(db, [row("10004", "in/ann-lee")], undefined, true);
    assert.deepEqual(await deletePerson(db, "in/Ann-Lee"), { statements: 2, pool: 0, signals: 0 });
    await persistStatements(db, [row("10005", "in/ann-lee")], undefined, true);
    assert.deepEqual([await ids(false), await ids(true)], [["10002"], []], "a deleted person does not return");
    assert.equal((await db.prepare("SELECT * FROM hiring_review").all()).results.length, 0);
  } finally { await mf.dispose(); }
});

test("the free X search runs when no money is left, and its off switch stops it", async () => {
  let calls = 0;
  const fetcher = (async () => { calls += 1; return new Response("{}", { headers: { "x-treg-cost-micro": "0" } }); }) as typeof fetch;
  const ledger = memorySpendLedger({ llm: 10 }, 0);
  const run = (env: Record<string, string>, id: string) =>
    tregCall(id, { method: "GET" }, { config: tregConfigFromEnv({ TREG_TOKEN: "test", ...env })!, ledger, fetcher });
  await run({}, "treg.x.search.posts:free");
  assert.equal(calls, 1);
  assert.equal(ledger.entries.length, 0);
  await assert.rejects(run({}, "getxapi.x.search.posts"), /paid_monthly_cap_reached/);
  await assert.rejects(run({}, "treg.x.search.posts"), /routed_treg_endpoints_are_not_allowed/);
  await assert.rejects(run({ PAID_STEPS_OFF: "x-search-free" }, "treg.x.search.posts:free"), /paid_step_off:x-search-free/);
  assert.equal(calls, 1);
});

const nativePage = (dates: string[], totalPages = 3) => ({ pagination: { totalPages }, elements: dates.map((date, index) => ({
  linkedinUrl: `https://www.linkedin.com/posts/ann-lee_activity-754121146071525785${index}-x?utm=1`, content: "I'm hiring an engineer", postedAt: { date },
  author: { type: "profile", name: "Ann Lee", info: "CEO at Northwind", linkedinUrl: "https://www.linkedin.com/in/ann-lee?miniProfileUrn=x" } })) });

test("LinkedIn search: the provider's own answer, its hidden errors, and pages back to the last scan", () => {
  const page = nativePage(["2026-12-29T20:00:00Z", "2026-12-29T10:00:00Z"]);
  const [found] = parseLinkedInSearch(page);
  assert.deepEqual([found.authorHandle, found.authorName, found.authorBio, found.postedAt], ["in/ann-lee", "Ann Lee", "CEO at Northwind", "2026-12-29T20:00:00.000Z"]);
  assert.equal(linkedInSearchError(page), null);
  assert.equal(linkedInSearchError({ status: 400, error: "too many items", elements: null }), "too many items");
  assert.equal(hasNextPage(page, 1, "2026-12-29T00:00:00Z"), true);
  assert.equal(hasNextPage(page, 1, "2026-12-29T12:00:00Z"), false, "the rest was read by the last scan");
  assert.equal(hasNextPage(page, 3, "2026-12-29T00:00:00Z"), false);
});

test("LinkedIn searches stay inside the provider's rules and the free calls of a day", () => {
  assert.equal(new Set(LINKEDIN_QUERIES.map((query) => JSON.stringify(query))).size, LINKEDIN_QUERIES.length);
  for (const { search } of LINKEDIN_QUERIES) assert.ok((search.match(/\b(?:OR|AND|NOT)\b/g) || []).length <= 5, search);
  assert.ok(LINKEDIN_QUERIES.reduce((sum, query) => sum + query.pages, 0) <= 40);
  const handles = Array.from({ length: 95 }, (_, index) => `in/person-${index}`), pages = Array.from({ length: 300 }, (_, index) => `https://www.linkedin.com/company/firm-${index}/about`);
  const days = [0, 1, 2].map((day) => followQueries([...handles, "x_person"], pages, day));
  for (const day of days) {
    assert.equal(day.length, 16);
    assert.ok(day.every((query) => (query.profile || query.authorsCompany)!.split(",").length <= 10), "the provider takes 10 at most");
  }
  const read = (key: "profile" | "authorsCompany") => new Set(days.flat().flatMap((query) => query[key]?.split(",") || []));
  assert.deepEqual([read("profile").size, read("authorsCompany").size], [95, 300], "each person and company gets a turn");
  assert.deepEqual(followQueries(["x_person"], [], 5), []);
});

test("LinkedIn posts by recruiters are dropped before the AI", () => {
  const keeps = (info: string) => mayBeHiringOnLinkedIn(parseLinkedInSearch(linkedInPayload({ content: "I'm hiring two engineers", info }))[0]);
  for (const info of ["Senior Technical Recruiter @ Northwind", "Talent Acquisition at Northwind", "Talent Partner"]) assert.ok(!keeps(info), info);
  for (const info of ["Co-founder @ Northwind", "VP Engineering, Northwind", "CEO, Northwind: talent intelligence"]) assert.ok(keeps(info), info);
});

test("a free call to a provider's own endpoint keeps its GET", async () => {
  let asked: [string, string | undefined, unknown] | null = null;
  const fetcher = (async (url: string, init: RequestInit) => { asked = [String(url), init.method, init.body]; return new Response("{}", { headers: { "x-treg-cost-micro": "0" } }); }) as unknown as typeof fetch;
  await tregCall(LINKEDIN_SEARCH, { method: "GET", query: { search: "hiring", page: "2" } }, { config: tregConfigFromEnv({ TREG_TOKEN: "test" })!, ledger: memorySpendLedger({}, 0), fetcher });
  assert.match(asked![0], /search=hiring&page=2/);
  assert.deepEqual(asked!.slice(1), ["GET", undefined]);
});

test("the post scan rests on weekends and US federal holidays, by the US Eastern date, and the next one reaches back", () => {
  const slot = (day: string) => new Date(`${day}T00:10:00Z`);
  // The slot of 00:10 UTC is the evening before in the US, in summer and in winter.
  for (const day of ["2027-01-02", "2027-01-03", "2027-01-04", "2026-12-26", "2027-01-19", "2027-07-06", "2027-11-26", "2028-01-01"]) assert.ok(scanRests(slot(day)), day);
  for (const day of ["2026-12-31", "2027-01-01", "2027-01-05", "2027-01-20", "2027-07-07", "2027-11-25", "2027-11-27"]) assert.ok(!scanRests(slot(day)), day);
  assert.deepEqual(["2027-01-01", "2027-01-05", "2027-01-12", "2027-01-20", "2027-11-27"].map((day) => daysSinceScan(slot(day))), [1, 4, 3, 4, 2]);
  for (let at = slot("2026-01-01").getTime(); at < slot("2036-01-01").getTime(); at += 86_400_000) assert.ok(daysSinceScan(new Date(at)) <= 5, "the searches of a week cover each gap");
});
