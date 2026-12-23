import assert from "node:assert/strict";
import test from "node:test";
import { fetchStructuredCareerSource } from "../lib/structured-career-page";
import { looksLikeRoleTitle, rolesFromCareersPage } from "../lib/careers-page-roles";
import { chooseSite, domainsInStory, isDatabasePage, siteLinksOnStory, findCompanySite, formDContact, proofIsEnough, shortName, siteProofs, type RaiseFacts, type SiteCandidate } from "../lib/radar/company-site";
import { boardResult, domainRecord, raisesToLookUp, storedSiteDiffers, type LookupRaise } from "../lib/radar/raise-lookup-plan";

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

test("the daily run takes new Seed and Series A raises in the US and Canada that are not on the site", () => {
  const row = (id: string, over: Partial<LookupRaise> = {}): LookupRaise => ({ id, company_name: id, company_domain: null, round_type: "seed", amount_usd: 1, announced_on: "2026-12-01", source_kind: "news", country: "US", evidence: ["https://news.example/a"], ...over });
  const now = new Date("2026-12-23T00:00:00Z");
  const due = raisesToLookUp([
    row("old", { announced_on: "2026-11-01" }), row("new", { round_type: "series_a", country: "CA" }),
    row("pre", { round_type: "pre_seed" }), row("later", { round_type: "series_b" }), row("abroad", { country: null }),
    row("live", { company_domain: "www.live.com" }), row("recent"), row("retry", { announced_on: "2026-10-01" }), row("done", { announced_on: "2026-10-01" }),
  ], new Set(["live.com"]), {
    recent: { at: "2026-12-20T00:00:00Z", tries: 1, outcome: "no_website" },
    retry: { at: "2026-12-01T00:00:00Z", tries: 1, outcome: "no_roles_found" },
    done: { at: "2026-10-01T00:00:00Z", tries: 5, outcome: "no_website" },
  }, 10, now);
  assert.deepEqual(due.map((item) => item.id), ["new", "old", "retry"]);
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
