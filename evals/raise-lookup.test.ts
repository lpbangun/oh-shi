import { detectAtsCandidatesFromLinks } from "../lib/ats-adapters";
import { validateRaise } from "../lib/radar/import";
import { isParkedPage } from "../lib/radar/domain-resolve";
import assert from "node:assert/strict";
import test from "node:test";
import { fetchStructuredCareerSource } from "../lib/structured-career-page";
import { embeddedJobIds, looksLikeRoleTitle, openRolesLinks, rolesFromCareersPage, samePageText, saysItHires, showHiddenEmails, statedPlace } from "../lib/careers-page-roles";
import { onMainTopic, guessedBoardIsCompany, linkedBoardIsCompany, isOtherRaise, chooseSite, domainsInStory, isDatabasePage, siteLinksOnStory, findCompanySite, formDContact, proofIsEnough, shortName, siteProofs, type RaiseFacts, type SiteCandidate } from "../lib/radar/company-site";
import { boardResult, checkedInTime, checkOutcome, domainRecord, knownSite, raisesToLookUp, storedSiteDiffers, withinJobRoom, type CheckFacts, type LookupRaise } from "../lib/radar/raise-lookup-plan";

const FORM_D = `<edgarSubmission><primaryIssuer><entityName>Kaliber Labs Inc.</entityName><issuerAddress><city>SAN FRANCISCO</city><stateOrCountry>CA</stateOrCountry></issuerAddress><issuerPhoneNumber>415-555-0123</issuerPhoneNumber></primaryIssuer>
<relatedPersonsList><relatedPersonInfo><relatedPersonName><firstName>Ray</firstName><middleName>Q</middleName><lastName>Rahman</lastName></relatedPersonName></relatedPersonInfo></relatedPersonsList></edgarSubmission>`;

const raise = (over: Partial<RaiseFacts> = {}): RaiseFacts => ({ companyName: "Kaliber Labs Inc.", evidence: [], sourceKind: "form_d", roundType: "seed", amountUsd: 4_257_647, contact: formDContact(FORM_D), ...over });
const site = (text: string, domain = "kaliberlabs.com") => ({ domain, html: text, text, from: "guess" as const });

test("Form D gives the phone, city and people of the issuer", () => {
  assert.deepEqual(formDContact(FORM_D), { city: "SAN FRANCISCO", state: "CA", phone: "415-555-0123", people: ["Ray Rahman"] });
});

test("a Form D phone number or a person on the site proves the site", () => {
  assert.ok(siteProofs(raise(), site("Kaliber Labs. Call (415) 555-0123"), [], []).includes("phone_on_site"));
  assert.ok(siteProofs(raise(), site("Kaliber Labs. Ray Q. Rahman, founder"), [], []).includes("person_on_site"));
  assert.equal(siteProofs(raise(), site("Kaliber Labs. Call (212) 555-9999"), [], []).includes("phone_on_site"), false);
});

test("a name match alone is never enough", () => {
  assert.equal(proofIsEnough(["unusual_name", "exact_domain"]), false);
  assert.equal(proofIsEnough(["exact_domain", "place_on_site"]), true);
  assert.equal(proofIsEnough(["story_links_site"]), true);
  assert.equal(proofIsEnough(["same_business"]), false);
});

test("a story proves only the domain it links on the company name", () => {
  const story = { title: "Marc raises $5M", url: "https://finsmes.com/x.html", snippet: "[Marc](https://trymarc.com/), a NYC-based platform, raised $5M led by [Marc Capital Partners](https://marccap.com)" };
  assert.deepEqual(domainsInStory(story, "Marc").includes("trymarc.com"), true);
  assert.deepEqual(domainsInStory({ ...story, snippet: "Backed by [Accel](https://accel.com)" }, "Marc"), []);
});

test("two companies that fit equally well give no site", () => {
  const item = (domain: string): SiteCandidate => ({ domain, from: "guess", websiteUrl: `https://${domain}/`, title: "", proofs: ["person_on_site"], reject: null });
  assert.equal(chooseSite([item("a.com"), item("b.com")]).reason, "two_companies");
  assert.equal(chooseSite([item("a.com")]).domain, "a.com");
  assert.equal(chooseSite([]).reason, "no_candidate");
});

test("a namesake with no agreeing fact is refused end to end", async () => {
  const pages: Record<string, string> = { "https://trunktechnologies.com/": "<html><title>Trunk Technologies</title><body>Trunk Technologies sells luggage in Leeds.</body></html>" };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const out = await findCompanySite(raise({ companyName: "Trunk Technologies, Inc." }), { fetcher, search: async () => [] });
  assert.equal(out.domain, null);
  assert.equal(out.reason, "no_proof");
});

test("a contact page with the filing phone number proves a site", async () => {
  const pages: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. <a href="/contact">Contact</a></body></html>`,
    "https://kaliberlabs.com/contact": `<html><title>Contact</title><body>Call (415) 555-0123.</body></html>`,
  };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const out = await findCompanySite(raise(), { fetcher, search: async () => [] });
  assert.equal(out.domain, "kaliberlabs.com");
  assert.equal(out.reason, "accepted");
  assert.ok(out.proofs.includes("phone_on_site"));
});

test("an our-story page with the filing person proves a site", async () => {
  const pages: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. <a href="/our-story">Our story</a></body></html>`,
    "https://kaliberlabs.com/our-story": `<html><title>Our story</title><body>Kaliber Labs was founded by Ray Q. Rahman.</body></html>`,
  };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const out = await findCompanySite(raise(), { fetcher, search: async () => [] });
  assert.equal(out.domain, "kaliberlabs.com");
  assert.equal(out.reason, "accepted");
  assert.ok(out.proofs.includes("person_on_site"));
});

test("at most 4 extra pages are read, and none after a strong proof", async () => {
  const asked: string[] = [];
  const fetcherFor = (pages: Record<string, string>) => (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    asked.push(url);
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const weak = `<html><title>Page</title><body>Kaliber Labs.</body></html>`;
  const links = `<a href="/contact">Contact</a><a href="/about">About</a><a href="/people">People</a><a href="/team">Team</a><a href="/our-story">Story</a><a href="/founders">Founders</a>`;
  const many: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. ${links}</body></html>`,
    "https://kaliberlabs.com/contact": weak, "https://kaliberlabs.com/about": weak, "https://kaliberlabs.com/people": weak,
    "https://kaliberlabs.com/team": weak, "https://kaliberlabs.com/our-story": weak, "https://kaliberlabs.com/founders": weak,
  };
  const extras = () => asked.filter((url) => url.startsWith("https://kaliberlabs.com/") && url !== "https://kaliberlabs.com/");
  await findCompanySite(raise(), { fetcher: fetcherFor(many), search: async () => [] });
  assert.deepEqual(extras(), ["https://kaliberlabs.com/people", "https://kaliberlabs.com/team", "https://kaliberlabs.com/founders", "https://kaliberlabs.com/contact"]);

  asked.length = 0;
  const strong: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. <a href="/contact">Contact</a><a href="/people">People</a></body></html>`,
    "https://kaliberlabs.com/people": `<html><title>People</title><body>Ray Q. Rahman founded Kaliber Labs.</body></html>`,
    "https://kaliberlabs.com/contact": `<html><title>Contact</title><body>Call (415) 555-0123.</body></html>`,
  };
  const out = await findCompanySite(raise(), { fetcher: fetcherFor(strong), search: async () => [] });
  assert.equal(out.reason, "accepted");
  assert.ok(out.proofs.includes("person_on_site"));
  assert.deepEqual(extras(), ["https://kaliberlabs.com/people"]);
});

test("a raise without contact asks for no extra page", async () => {
  const asked: string[] = [];
  const pages: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. <a href="/contact">Contact</a><a href="/people">People</a></body></html>`,
    "https://kaliberlabs.com/contact": `<html><title>Contact</title><body>Call (415) 555-0123.</body></html>`,
    "https://kaliberlabs.com/people": `<html><title>People</title><body>Ray Q. Rahman founded Kaliber Labs.</body></html>`,
  };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    asked.push(url);
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const out = await findCompanySite(raise({ sourceKind: "news", contact: null }), { fetcher, search: async () => [] });
  const extras = asked.filter((url) => url.startsWith("https://kaliberlabs.com/") && url !== "https://kaliberlabs.com/");
  assert.deepEqual(extras, []);
  assert.equal(out.domain, null);
});

test("a contact page of a namesake with another phone and another city gives no site", async () => {
  const pages: Record<string, string> = {
    "https://kaliberlabs.com/": `<html><title>Kaliber Labs</title><body>Kaliber Labs makes software. <a href="/contact">Contact</a></body></html>`,
    "https://kaliberlabs.com/contact": `<html><title>Contact</title><body>New York office. Call (212) 555-9999.</body></html>`,
  };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return pages[url] ? new Response(pages[url], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const out = await findCompanySite(raise(), { fetcher, search: async () => [] });
  assert.equal(out.domain, null);
  assert.equal(out.reason, "no_proof");
});

test("shortName drops the legal ending", () => {
  assert.equal(shortName("Kaliber Labs Inc."), "Kaliber Labs");
  assert.equal(shortName("North Beam, Inc."), "North Beam");
});

test("roles need a title and a way to apply, on a careers page", () => {
  const html = `<nav><a href="/careers/engineering-manager">Engineering Manager</a></nav>
    <a href="/careers/founding-engineer"><h3>Founding Engineer</h3><p>San Francisco</p></a>
    <h3>Account Executive</h3><p>New York</p><a href="mailto:jobs@acme.ai">Apply by email</a>
    <h3>Head of Engineering</h3><p>Jane leads our team.</p>`;
  assert.deepEqual(rolesFromCareersPage(html, "https://acme.ai/careers").map((role) => role.title), ["Founding Engineer", "Account Executive"]);
  assert.deepEqual(rolesFromCareersPage(html, "https://acme.ai/team"), []);
  assert.equal(looksLikeRoleTitle("We are looking for an engineer who cares."), false);
  assert.equal(looksLikeRoleTitle("Senior Mechanical Engineer"), true);
});

test("a story page gives the link on the company's name, not the investor's", () => {
  const html = `<p><a href="https://www.usemarc.com/">Marc</a> raised $5M led by <a href="https://work-bench.com/">Work-Bench</a>. <a href="https://twitter.com/marc">Marc</a> <a href="https://othernews.com/2026/10/marc-raises-5m">Marc raises $5M</a></p>`;
  assert.deepEqual(siteLinksOnStory(html, "https://thefnn.com/p/x", "Marc"), ["usemarc.com"]);
});

test("a filing database is a lead, not a story", () => {
  assert.equal(isDatabasePage("https://streetzero.com/deals/altius-orthopedics-inc-3fa9f7"), true);
  assert.equal(isDatabasePage("https://thefnn.com/p/exclusive-marc-raises-5m"), false);
});

test("a site that shows only the short form of the name is refused", async () => {
  const page = "<html><title>Employment Background Checks | Critical Research</title><body>Critical Research, Leesburg. Employment screening reports, courts, records.</body></html>";
  const fetcher = (async (input: string | URL | Request) => String(input) === "https://criticalresearch.com/"
    ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 })) as typeof fetch;
  const out = await findCompanySite(raise({ companyName: "Critical AI Research, Inc.", contact: { city: "LEESBURG", state: "IN", phone: "", people: [] } }), { fetcher, search: async () => [] });
  assert.equal(out.domain, null);
});

test("the live reader takes a plain role only with its own page, a US or Canada place and a description", async () => {
  const text = "You will build the core product with the founders and talk to customers each week. ".repeat(4);
  const pages: Record<string, string> = {
    "https://acme.ai/careers": `<a href="/careers/founding-engineer"><h3>Founding Engineer</h3><p>San Francisco, CA</p></a><a href="/careers/designer"><h3>Product Designer</h3><p>Berlin, Germany</p></a>`,
    "https://acme.ai/careers/founding-engineer": `<h1>Founding Engineer</h1><p>${text}</p>`,
    "https://acme.ai/careers/designer": `<h1>Product Designer</h1><p>${text}</p>`,
  };
  const fetcher = (async (input: string | URL | Request) => pages[String(input)]
    ? new Response(pages[String(input)], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 })) as typeof fetch;
  const { jobs } = await fetchStructuredCareerSource("https://acme.ai/careers", fetcher);
  assert.deepEqual(jobs.map((job) => [job.title, job.location, job.canonicalUrl]), [["Founding Engineer", "San Francisco, CA", "https://acme.ai/careers/founding-engineer"]]);
});

test("on a hiring service that companies share, only the company's own folder is read", async () => {
  const ad = `<h1>Fractional recruiters</h1><p>Berkeley, CA</p><p>${"We work with recruiters for our customers each week. ".repeat(6)}</p>`;
  const asked: string[] = [];
  const pages: Record<string, string> = {
    "https://jobs.dover.com/acme?src=app": `<a href="/acme/1234">Software Engineer</a><a href="https://www.dover.com/careers/recruiters">Fractional recruiters</a><a href="/other/jobs/1">Sales Lead</a>`,
    "https://www.dover.com/careers/recruiters": ad, "https://jobs.dover.com/other/jobs/1": ad, "https://jobs.dover.com/jobs": ad,
  };
  const fetcher = (async (input: string | URL | Request) => { asked.push(String(input)); return pages[String(input)]
    ? new Response(pages[String(input)], { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 }); }) as typeof fetch;
  await fetchStructuredCareerSource("https://jobs.dover.com/acme?src=app", fetcher).catch(() => null);
  assert.deepEqual(asked.filter((url) => !/robots|sitemap|jobs\.dover\.com\/acme/.test(url)), []);
});

const lookupRow = (id: string, over: Partial<LookupRaise> = {}): LookupRaise => ({ id, company_name: id, company_domain: null, round_type: "seed", amount_usd: 1, announced_on: "2026-12-01", source_kind: "news", country: "US", evidence: ["https://news.example/a"], ...over });

test("a new raise is checked every day in its first week, then every week, then older ones; not other countries or companies on the site", () => {
  const row = lookupRow;
  const now = new Date("2026-12-23T00:00:00Z");
  const due = raisesToLookUp([
    row("old", { announced_on: "2026-11-01" }), row("oldPre", { announced_on: "2026-11-01", round_type: "pre_seed" }), row("new", { round_type: "series_a", country: "CA" }),
    row("pre", { round_type: "pre_seed" }), row("later", { round_type: "series_b" }), row("abroad", { country: "GB" }), row("unstated", { country: null, announced_on: "2026-11-15" }),
    row("live", { company_domain: "www.live.com" }), row("yesterday", { announced_on: "2026-12-18" }), row("today", { announced_on: "2026-12-18" }), row("failed"),
    row("weekly"), row("weekOver"), row("noRoom"),
    row("retry", { announced_on: "2026-10-01" }), row("lastWeek", { announced_on: "2026-10-01" }), row("enough", { announced_on: "2026-08-01" }),
  ], new Set(["live.com"]), {
    yesterday: { at: "2026-12-22T01:00:00Z", tries: 9, outcome: "no_website" },
    today: { at: "2026-12-22T20:00:00Z", tries: 1, outcome: "no_open_jobs" },
    failed: { at: "2026-12-22T20:00:00Z", tries: 1, outcome: "check_failed" },
    weekly: { at: "2026-12-18T00:00:00Z", tries: 9, outcome: "no_open_jobs" },
    weekOver: { at: "2026-12-16T00:30:00Z", tries: 9, outcome: "no_open_jobs" },
    noRoom: { at: "2026-12-22T01:00:00Z", tries: 9, outcome: "over_job_limit" },
    retry: { at: "2026-12-01T00:00:00Z", tries: 1, outcome: "no_website" },
    enough: { at: "2026-12-01T00:00:00Z", tries: 5, outcome: "no_website" },
    lastWeek: { at: "2026-12-16T00:00:00Z", tries: 1, outcome: "no_website" },
  }, 20, now);
  assert.deepEqual(due.map((item) => item.id), ["new", "later", "pre", "yesterday", "failed", "weekOver", "noRoom", "unstated", "old", "retry"]);
});

test("a website from an earlier check needs no new search, unless the raise has another one now", () => {
  const mark = { at: "2026-12-22T01:00:00Z", tries: 1, outcome: "no_open_jobs", domain: "acme.ai", websiteUrl: "https://www.acme.ai/" };
  assert.deepEqual(knownSite(lookupRow("a", { company_domain: "acme.ai" }), mark), { domain: "acme.ai", websiteUrl: "https://www.acme.ai/" });
  assert.equal(knownSite(lookupRow("a", { company_domain: "acme.com" }), mark), null);
  assert.equal(knownSite(lookupRow("a"), { ...mark, domain: undefined }), null);
});

test("the share of recent raises with a check in time counts companies on the site", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const raises = [lookupRow("a"), lookupRow("b", { announced_on: "2026-12-20" }), lookupRow("weekly"), lookupRow("late"), lookupRow("c", { company_domain: "live.com" }), lookupRow("d"), lookupRow("old", { announced_on: "2026-10-01" }), lookupRow("abroad", { country: "GB" })];
  const mark = (at: string) => ({ at, tries: 1, outcome: "no_website" });
  assert.deepEqual(checkedInTime(raises, new Set(["live.com"]), { a: mark("2026-12-23T01:00:00Z"), b: mark("2026-12-21T01:00:00Z"), weekly: mark("2026-12-18T01:00:00Z"), late: mark("2026-12-15T01:00:00Z") }, now), { recent: 6, checked: 3 });
});

test("each check has one plain result, and a failed read is never no jobs", () => {
  const facts: CheckFacts = { domain: "acme.ai", searchFailed: false, held: false, sent: null, found: false, needsPerson: false, careersUrl: null, rolesSeen: 0, saysItHires: false, careersError: null, boardNotes: "" };
  const outcome = (over: Partial<CheckFacts>) => checkOutcome({ ...facts, ...over }).outcome;
  assert.equal(outcome({ domain: null }), "no_website");
  assert.equal(outcome({ domain: null, searchFailed: true }), "check_failed");
  assert.equal(outcome({}), "no_careers_page");
  assert.equal(outcome({ careersError: "website HTTP 503" }), "check_failed");
  assert.equal(outcome({ careersUrl: "https://acme.ai/careers" }), "no_open_jobs");
  assert.equal(outcome({ careersUrl: "https://acme.ai/careers", saysItHires: true }), "jobs_not_readable");
  assert.equal(outcome({ careersUrl: "https://acme.ai/careers", boardNotes: "site-crawl: gem:acme HTTP 503" }), "check_failed");
  assert.equal(outcome({ boardNotes: "ats-slug: lever:acme has no US-eligible jobs" }), "no_us_jobs");
  assert.equal(outcome({ careersUrl: "https://acme.ai/careers", rolesSeen: 3 }), "jobs_not_readable");
  assert.equal(outcome({ found: true, sent: "activated" }), "open_jobs");
  assert.equal(outcome({ found: true, sent: "board_owned_elsewhere" }), "jobs_not_readable");
  assert.equal(outcome({ needsPerson: true, careersUrl: "https://acme.ai/careers" }), "jobs_not_readable");
  assert.equal(outcome({ found: true, held: true }), "over_job_limit");
});

test("a website that a raise already has is never replaced", () => {
  const base = { id: "a", company_name: "Acme", round_type: "seed", amount_usd: 1, announced_on: "2026-12-01", source_kind: "news", evidence: ["https://news.example/a"] };
  const found = { domain: "acme.ai", websiteUrl: "https://acme.ai/", boardUrl: null, pageUrl: "https://acme.ai/careers" };
  const differs = { raise: { ...base, company_domain: "acme.com" }, ...found };
  assert.equal(storedSiteDiffers(differs), true);
  assert.equal(domainRecord(differs), null);
  assert.equal(boardResult(differs), null);
  const open = { raise: { ...base, company_domain: null }, ...found };
  assert.equal(domainRecord(open)?.homepageEvidence, true);
  assert.deepEqual(boardResult(open), { domain: "acme.ai", evidenceUrls: [], structuredUrl: "https://acme.ai/careers", pages: [], error: null });
});

test("an older raise of another company with the same name is not a story about this raise", () => {
  const mural = raise({ companyName: "Mural", sourceKind: "news", roundType: "series_a", amountUsd: 15_000_000, announcedOn: "2026-10-21", contact: null });
  const hit = (title: string, url: string) => ({ title, url, snippet: "" });
  assert.equal(isOtherRaise(hit("Mural raises $23M to reimagine visual collaboration", "https://mural.co/blog/growth"), mural), true);
  assert.equal(isOtherRaise(hit("Mural raises its Series A", "https://techcrunch.com/2020/01/27/mural-raises-series-a"), mural), true);
  assert.equal(isOtherRaise(hit("Mural Raises $15M in Series A Funding", "https://www.finsmes.com/2026/10/mural-raises-15m-in-series-a-funding.html"), mural), false);
  // The Italian Pillar (construction) is not the US Pillar that raised $20M.
  const pillar = raise({ companyName: "Pillar", sourceKind: "news", roundType: "seed", amountUsd: 20_000_000, announcedOn: "2026-12-21", contact: null });
  const euro = hit("Pillar raises €12M seed to build the AI operating system for construction", "https://vestbee.com/insights/articles/pillar-raises-12-m");
  assert.equal(isOtherRaise(euro, pillar), true);
  assert.equal(isOtherRaise(euro, { ...pillar, amountUsd: 14_100_000 }), false);
  assert.equal(isOtherRaise(euro, { ...pillar, amountUsd: 12_000_000 }), false);
});

test("the website a news raise already has wins over a namesake with weak proof", () => {
  const item = (domain: string, proofs: SiteCandidate["proofs"]): SiteCandidate => ({ domain, from: "search", websiteUrl: `https://${domain}/`, title: "", proofs, reject: null });
  const stored = item("halluminate.ai", ["exact_domain", "stored_on_raise"]);
  assert.equal(chooseSite([item("halluminate.online", ["same_business", "exact_domain"]), stored]).domain, "halluminate.ai");
  assert.equal(chooseSite([item("snag.app", ["story_links_site", "exact_domain"]), stored]).domain, "snag.app");
});

test("a namesake does not replace the website that the story links when that one is down", () => {
  const item = (domain: string, from: SiteCandidate["from"], proofs: SiteCandidate["proofs"], reject: string | null = null): SiteCandidate => ({ domain, from, websiteUrl: `https://${domain}/`, title: "", proofs, reject });
  const down = item("earthen.energy", "story", [], "http_404");
  assert.equal(chooseSite([down, item("earthen.io", "guess", ["same_business", "exact_domain"])]).domain, null);
  assert.equal(chooseSite([down, item("earthen.io", "guess", ["round_on_site", "exact_domain"])]).domain, "earthen.io");
  assert.equal(chooseSite([item("earthen.io", "guess", ["same_business", "exact_domain"])]).domain, "earthen.io");
});

test("a guessed job board must name the company's own website", () => {
  const fits = (siteDomain: string, jobText: string, boardWebsite: string | null = null) => guessedBoardIsCompany({ siteDomain, boardWebsite, jobTexts: [jobText] });
  assert.equal(fits("newton.ai", "Newton, powered by Affle, is a platform for iOS app growth and marketing"), false);
  assert.equal(fits("newton.ai", "Read more at https://newton.ai/about"), true);
  assert.equal(fits("newton.ai", "", "https://www.newton.ai"), true);
  // Same name and same kind of business, but another company: Manifest Cyber, Ora Clinical.
  assert.equal(fits("manifest.sh", "Manifest is on a mission to secure the global software and AI supply chain. Our platform automates analysis"), false);
  assert.equal(fits("ora.ai", "Ora guides clients. See www.oraclinical.com"), false);
  assert.equal(fits("intelligems.ai", "Write to jobs@intelligems.io"), true);
});

test("product words inside a title do not hide a role", () => {
  for (const title of ["AI SOLUTIONS ARCHITECT", "Customer Success Manager", "Platform Engineer"]) assert.equal(looksLikeRoleTitle(title), true, title);
  assert.equal(looksLikeRoleTitle("Operations Platform"), false);
});

test("a careers page without roles gives the link to its list", () => {
  const html = `<a href="/team">Our team</a><a href="https://acme.example/board">See open positions</a><a href="#top">View open roles</a>`;
  assert.deepEqual(openRolesLinks(html, "https://acme.ai/careers"), ["https://acme.example/board"]);
});

test("a guessed site for a Form D raise needs a fact from the filing", async () => {
  const page = "<html><title>Loop Data</title><body>Loop Data: scanner websites security monitoring vulnerability protection hosting audits.</body></html>";
  const fetcher = (async (input: string | URL | Request) => String(input) === "https://loopdata.com/"
    ? new Response(page, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 })) as typeof fetch;
  const story = { title: "Loop Data raises $3.1M", url: "https://news.example/loop-data-raises", snippet: "Loop Data raised funding for scanner websites security monitoring vulnerability protection hosting audits." };
  const out = await findCompanySite(raise({ companyName: "Loop Data, Inc.", contact: { city: "AUSTIN", state: "TX", phone: "", people: ["Ann Lee"] } }), { fetcher, search: async () => [story] });
  assert.equal(out.domain, null);
});

test("the daily run stops at the open job cap", () => {
  const finding = (id: string, jobs: number) => ({ raise: { id, company_name: id, company_domain: null, round_type: "seed", amount_usd: 1, announced_on: "2026-12-01", source_kind: "news", evidence: ["https://news.example/a"] },
    domain: `${id}.ai`, websiteUrl: `https://${id}.ai/`, boardUrl: `https://jobs.ashbyhq.com/${id}`, pageUrl: null, jobs });
  assert.deepEqual(withinJobRoom([finding("a", 6), finding("b", 5), finding("c", 4)], 10).map((item) => item.raise.id), ["a", "c"]);
});

test("Earendil's page: roles with only a place and an email link, and only the US ones are published", async () => {
  const row = (title: string, place: string) => `<li><h3>${title}</h3><span>${place}</span><a href="mailto:join@earendil.com?subject=Application%20to%20${encodeURIComponent(title)}">APPLY<span>: ${title}</span></a></li>`;
  const html = `<h1>Join</h1><ul>${row("Developer Relations", "SF")}${row("Founder's Office", "Vienna")}${row("Member of the Technical Staff", "Vienna, SF, London")}${row("MTS, Infrastructure", "Vienna, SF")}</ul>`;
  assert.deepEqual(rolesFromCareersPage(html, "https://earendil.com/join/").map((role) => role.title), ["Developer Relations", "Founder's Office", "Member of the Technical Staff", "MTS, Infrastructure"]);
  const fetcher = (async (input: string | URL | Request) => String(input) === "https://earendil.com/join/"
    ? new Response(html, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 })) as typeof fetch;
  const { jobs } = await fetchStructuredCareerSource("https://earendil.com/join/", fetcher);
  assert.deepEqual(jobs.map((job) => [job.title, job.location]), [["Developer Relations", "San Francisco"], ["Member of the Technical Staff", "Vienna, San Francisco, London"], ["MTS, Infrastructure", "Vienna, San Francisco"]]);
});

test("a one-word name needs the main topic of the stories, not only common software words", () => {
  const stories = [{ title: "Nanos raises $8.6M to change medicine delivery for animals", url: "https://a.com", snippet: "Veterinary medicine for animals without injections, for customers and agents" },
    { title: "Nanos: animals, medicine", url: "https://b.com", snippet: "A veterinary company for animals" }];
  assert.equal(onMainTopic(stories, "Nanos", new Set(["agent", "customer", "personal", "software"])), false);
  assert.equal(onMainTopic(stories, "Nanos", new Set(["animal", "medicine", "injection"])), true);
});

test("a news site, a database or a domain for sale is not the website of a raised company", () => {
  const raise = (companyName: string, companyDomain: string, evidenceUrl: string) => {
    const result = validateRaise({ companyName, companyDomain, roundType: "seed", announcedOn: "2026-11-27", sourceKind: "news", sourceUrl: evidenceUrl, evidenceUrl, amountUsd: 6e6, confidence: 70 });
    return typeof result === "string" ? result : result.companyDomain;
  };
  assert.equal(raise("Avra", "theailandscape.com", "https://theailandscape.com/news/avra-raises-6m"), null);
  assert.equal(raise("Kalepa", "dealroom.co", "https://alleywatch.com/2026/11/kalepa-raises-75m"), null);
  assert.equal(raise("Blue Origin", "bloomberg.com", "https://bloomberg.com/news/x"), null);
  assert.equal(raise("Legion Health", "legionhealth.com", "https://legionhealth.com/blog/legion-health-raises-17m"), "legionhealth.com");
  assert.equal(raise("Avra", "avra.ai", "https://theailandscape.com/news/avra-raises-6m"), "avra.ai");
  assert.equal(isParkedPage("<title>Bean.com</title><p>Payment goes through a licensed third-party escrow service. Funds are released after the domain is in your registrar account.</p>"), true);
  assert.equal(isParkedPage("<title>Escrow for homes</title><p>We hold money in escrow until the sale closes.</p>"), false);
});

test("the place of a role is the location line, not the title or the word Location", () => {
  const title = "Enterprise Account Executive - Seattle";
  assert.equal(statedPlace([title, "Seattle, WA", "Full-time"], title), "Seattle, WA");
  assert.equal(statedPlace([title, "Full-time"], title), title);
  assert.equal(statedPlace(["Head of Talent", "Location New York City"], "Head of Talent"), "New York City");
});

test("one country with two names is shown once", async () => {
  const posting = { "@context": "https://schema.org", "@type": "JobPosting", title: "Founding Engineer", description: "Build the product with the founders in New York. ".repeat(8), datePosted: "2026-12-01", url: "https://acme.ai/careers/founding-engineer",
    hiringOrganization: { "@type": "Organization", name: "Acme" }, jobLocation: { "@type": "Place", address: { addressLocality: "New York", addressRegion: "NY", addressCountry: "US" } }, applicantLocationRequirements: { "@type": "Country", name: "USA" } };
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return url.pathname.startsWith("/careers") ? new Response(`<html><script type="application/ld+json">${JSON.stringify(posting)}</script><a href="https://acme.ai/careers/founding-engineer/apply">Apply</a></html>`, { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  }) as typeof fetch;
  const { jobs } = await fetchStructuredCareerSource("https://acme.ai/careers/founding-engineer", fetcher);
  assert.deepEqual(jobs.map((job) => job.location), ["New York, NY, US"]);
});

test("the board of an investor is not the company's own board", () => {
  const fits = (boardId: string, jobTexts: string[]) => linkedBoardIsCompany({ companyName: "Bevado", siteDomain: "bevado.com", boardId, jobTexts });
  assert.equal(fits("Pear-VC", ["Head of Content. Bevado is hiring", "Account Executive - Piston", "Founding Engineer - Takt"]), false);
  assert.equal(fits("bevado-careers", ["Account Executive"]), true);
  // A board under a former or legal name still says who hires.
  assert.equal(fits("leasebird", ["Engineer. Bevado is hiring", "Sales at Bevado"]), true);
  assert.equal(fits("leasebird", []), false);
});

test("a careers page with the same long menu as the home page is not the home page", () => {
  const menu = "Product Platform Solutions Customers Pricing Resources Documentation Company About Contact Careers ".repeat(6);
  const home = `${menu} The analytics suite for modern retail teams.`;
  assert.equal(samePageText(home, home), true);
  assert.equal(samePageText(home, `${menu} Join us. Open positions: Senior Quantum Engineer, Sherbrooke. Physicist, Boston.`), false);
});

test("a role in the subject of an email, with the place in the same card (Copley, Atlas Fusion)", () => {
  const html = `<a href="mailto:jobs@copley.example?subject=Application%3A%20Account%20Executive"><span>Account Executive</span> <span>Boston</span></a>
    <h3>Pulsed Power Engineer</h3><p>Boston, MA</p><a href="mailto:info@atlas.example?subject=Atlas%20Fusion%20application%3A%20Pulsed%20Power%20Engineer&amp;body=Hi">Apply</a>`;
  const roles = rolesFromCareersPage(html, "https://copley.example/careers");
  assert.deepEqual(roles.map((role) => role.title), ["Account Executive", "Pulsed Power Engineer"]);
  assert.deepEqual(roles.map((role) => statedPlace(role.context.split(" · "), role.title)), ["Boston", "Boston, MA"]);
});

test("an email address that Cloudflare hides is still a way to apply, and the link with a place wins (FaceSign)", () => {
  const hide = (value: string) => [0x2a, ...[...value].map((char) => char.charCodeAt(0) ^ 0x2a)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const link = `/cdn-cgi/l/email-protection#${hide("jobs@acme.example?subject=Application%3A%20Partnerships%20Lead")}`;
  assert.equal(showHiddenEmails(link), "mailto:jobs@acme.example?subject=Application%3A%20Partnerships%20Lead");
  const html = `<a href="#partnerships-lead">Partnerships Lead</a><section><h2>Partnerships Lead</h2><p>Remote, US</p><a href="${link}">Apply for Partnerships Lead</a></section>`;
  const [role, ...others] = rolesFromCareersPage(html, "https://acme.example/careers");
  assert.equal(others.length, 0);
  assert.match(role.applyUrl, /^mailto:jobs@acme\.example/);
  assert.equal(statedPlace(role.context.split(" · "), role.title), "Remote, US");
});

test("Learn more : Title under each role is a role, and the US one wins (QIZ)", () => {
  const card = (place: string, link: string) => `<h3>Implementation Engineer</h3><p>${place}</p><p>Full-time</p><a href="/open-positions/${link}">Learn more : Implementation Engineer</a>`;
  const roles = rolesFromCareersPage(`${card("Europe", "ie-eu")}${card("North America", "ie-na")}<a href="/careers/story">Learn more : Our culture</a>`, "https://qiz.example/careers/");
  assert.deepEqual(roles.map((role) => [role.title, role.applyUrl]), [["Implementation Engineer", "https://qiz.example/open-positions/ie-na"]]);
});

test("job numbers in the links show which job system the company hides, also with a space in its name (Spectral Labs)", () => {
  const roles = rolesFromCareersPage('<a href="/careers?ashby_jid=db2466aa-5d44">AI Engineer</a><a href="/careers?gh_jid=77">Data Engineer</a>', "https://spectral.example/careers");
  assert.deepEqual(embeddedJobIds(roles), { ashby: ["db2466aa-5d44"], greenhouse: ["77"] });
  assert.equal(detectAtsCandidatesFromLinks(["https://jobs.ashbyhq.com/Spectral%20Labs"])[0]?.boardId, "Spectral Labs");
});

test("the site that the story links wins over an equal namesake that was stored earlier (Acclaim)", () => {
  const item = (domain: string, proofs: SiteCandidate["proofs"]): SiteCandidate => ({ domain, from: "search", websiteUrl: `https://${domain}/`, title: "", proofs, reject: null });
  assert.equal(chooseSite([item("acclaim.example", ["same_business", "exact_domain", "stored_on_raise"]), item("withacclaim.example", ["story_links_site", "same_business"])]).domain, "withacclaim.example");
});

test("a page that speaks of open roles is not a page with no open jobs", () => {
  assert.equal(saysItHires("Our mission. View open roles. Why Obin"), true);
  assert.equal(saysItHires("Open positions. There are no open positions right now."), false);
  assert.equal(saysItHires("We are always happy to meet people."), false);
});

test("a salary line with a place in it is not the place of the job (Ixana)", () => {
  assert.equal(statedPlace(["Purchasing-power context ≈ $330k Bay Area equivalent", "Bengaluru, India"]), "");
});

test("the live reader takes roles from an address with a # part (Copley)", async () => {
  const html = '<a href="mailto:jobs@copley.example?subject=Application%3A%20Account%20Executive"><span>Account Executive</span> <span>Boston</span></a>';
  const fetcher = (async (input: string | URL | Request) => {
    if (new URL(String(input)).pathname !== "/company.html") return new Response("", { status: 404 });
    return new Response(html, { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  const { jobs } = await fetchStructuredCareerSource("https://copley.example/company.html#roles", fetcher);
  assert.deepEqual(jobs.map((job) => [job.title, job.location]), [["Account Executive", "Boston"]]);
});
