import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import {
  candidateDomains,
  discoveryCandidateId,
  domainsFromEvidence,
  pacedFetcher,
  raisesNeedingDomain,
  resolveRaiseDomain,
  scoreHomepage,
  textNamesCompany,
} from "../lib/radar/domain-resolve";
import { attachRaiseDomains, persistRaises } from "../lib/radar/store";
import type { RaiseRecord } from "../lib/radar/raises";

const page = (title: string, extra = "") =>
  `<!doctype html><html><head><title>${title}</title>${extra}</head><body><h1>Hello</h1></body></html>`;
const html = (body: string) => ({ status: 200, contentType: "text/html; charset=utf-8", html: body });

test("scorer accepts a homepage whose title or og:site_name names the company", () => {
  assert.equal(scoreHomepage({ ...html(page("Acme Robotics | Warehouse robots that pick")), companyName: "Acme Robotics, Inc." }).accepted, true);
  assert.equal(scoreHomepage({ ...html(page("AcmeRobotics - home")), companyName: "ACME ROBOTICS INC" }).accepted, true);
  assert.equal(scoreHomepage({ ...html(page("Acme &mdash; AI for logistics")), companyName: "Acme Labs, Inc." }).accepted, true);
  const og = scoreHomepage({ ...html(page("Home", `<meta property="og:site_name" content="Quillwork">`)), companyName: "Quillwork Technologies Corp" });
  assert.deepEqual(og, { accepted: true, reason: "og_site_name_names_company" });
});

test("scorer rejects parked, for-sale and unrelated pages", () => {
  const parked = [
    page("acmerobotics.com", "<p>This domain is for sale! Make an offer on this domain.</p>"),
    page("Acme Robotics", "<p>Buy this domain at HugeDomains.com</p>"),
    page("acmerobotics.io - Related Searches", "<a>Related Searches</a>"),
    page("Acme Robotics", "<script src='https://www.sedoparking.com/x.js'></script>"),
  ];
  for (const body of parked) {
    assert.deepEqual(scoreHomepage({ ...html(body), companyName: "Acme Robotics Inc" }), { accepted: false, reason: "parked_or_for_sale" });
  }
  // Unrelated site, and a substring that is not on a token boundary ("pacmed" contains "acme").
  assert.equal(scoreHomepage({ ...html(page("Best Pizza in Brooklyn")), companyName: "Acme Robotics Inc" }).accepted, false);
  assert.equal(scoreHomepage({ ...html(page("Pacmed clinical software")), companyName: "Acme Inc" }).accepted, false);
  assert.equal(scoreHomepage({ ...html(page("Acme Robotics")), status: 404, companyName: "Acme Robotics" }).accepted, false);
  assert.equal(scoreHomepage({ status: 200, contentType: "application/json", html: "{}", companyName: "Acme" }).accepted, false);
  // A name with nothing distinctive left never matches.
  assert.equal(scoreHomepage({ ...html(page("The Company")), companyName: "The Company, Inc." }).reason, "name_not_distinctive");
});

test("candidates: evidence domain first, then at most 8 guesses from the legal name", () => {
  const candidates = candidateDomains("Acme Robotics, Inc.", ["https://www.sec.gov/Archives/x", "https://blog.acmerobotics.com/post"]);
  assert.equal(candidates[0], "acmerobotics.com");
  assert.ok(candidates.length <= 8);
  assert.deepEqual(candidateDomains("Quillwork Labs LLC"), [
    "quillworklabs.com", "quillworklabs.ai", "quillworklabs.io", "quillworklabs.co",
    "getquillworklabs.com", "quillworklabshq.com", "tryquillworklabs.com", "quillwork.com",
  ]);
  assert.deepEqual(domainsFromEvidence(["https://techcrunch.com/2026/acme-robotics-raises"], "Acme Robotics"), []);
  assert.equal(textNamesCompany("Acme Robotics", "Acme Robotics Holdings LLC"), true);
});

test("eligibility: no domain, US/Canada, confidence >= 70, one lookup per company", () => {
  const base = { companyDomain: null, country: "US" as const, confidence: 70, announcedOn: "2026-12-01" };
  const picked = raisesNeedingDomain([
    { ...base, companyName: "Acme Robotics Inc" },
    { ...base, companyName: "ACME ROBOTICS, INC.", announcedOn: "2026-11-01" },
    { ...base, companyName: "Low Confidence Co", confidence: 50 },
    { ...base, companyName: "Has Domain Inc", companyDomain: "hasdomain.com" },
    { ...base, companyName: "Abroad GmbH", country: "other" as const },
  ], 40);
  assert.deepEqual(picked.map((raise) => raise.companyName), ["Acme Robotics Inc"]);
});

test("resolver reads robots, fetches one homepage per candidate and stops at the first match", async () => {
  const requests: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requests.push(url.href);
    if (url.hostname === "acmerobotics.com") {
      return url.pathname === "/robots.txt" ? new Response("User-agent: *\nAllow: /\n") : new Response(page("For sale", "<p>This domain is for sale</p>"), { headers: { "content-type": "text/html" } });
    }
    if (url.hostname === "acmerobotics.ai") {
      return url.pathname === "/robots.txt" ? new Response("", { status: 404 }) : new Response(page("Acme Robotics - robots for warehouses"), { headers: { "content-type": "text/html" } });
    }
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  const result = await resolveRaiseDomain({ companyName: "Acme Robotics, Inc.", evidence: ["https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml"] }, pacedFetcher(fetcher, { perHostMs: 0 }));
  assert.equal(result.domain, "acmerobotics.ai");
  assert.equal(result.method, "guess");
  assert.deepEqual(result.tried.map((item) => item.reason), ["parked_or_for_sale", "title_names_company"]);
  assert.equal(requests.length, 4); // robots + homepage, for two candidates
  assert.ok(!requests.some((url) => url.includes("sec.gov")));
});

test("resolver respects robots.txt disallow", async () => {
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname === "/robots.txt") return new Response("User-agent: *\nDisallow: /\n");
    return new Response(page("Acme Robotics"), { headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  const result = await resolveRaiseDomain({ companyName: "Acme Robotics" }, pacedFetcher(fetcher, { perHostMs: 0 }), { maxCandidates: 1 });
  assert.equal(result.domain, null);
  assert.match(result.tried[0].reason, /robots/);
});

test("pacing waits about a second between requests to the same host", async () => {
  let clock = 0;
  const waits: number[] = [];
  const fetcher = pacedFetcher((async () => new Response("ok")) as unknown as typeof fetch, {
    clock: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; },
  });
  await fetcher("https://a.example/robots.txt");
  await fetcher("https://b.example/");
  await fetcher("https://a.example/");
  assert.deepEqual(waits, [1_000]);
});

test("attaching a domain updates the raise once and queues it idempotently", async (t) => {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "radar-domain-resolve" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  // Same shape as lib/data.ts (discovery_queue is owned there).
  await db.prepare(`CREATE TABLE discovery_queue (
    id TEXT PRIMARY KEY, normalized_domain TEXT NOT NULL UNIQUE, company_name TEXT NOT NULL,
    website_url TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN (
      'discovered','resolving','canonical_source_found','active','needs_review','unsupported','rejected'
    )), first_discovered_at TEXT NOT NULL,
    last_attempted_at TEXT, discovery_version TEXT, last_outcome TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0, next_attempt_at TEXT, last_error TEXT,
    review_notes TEXT NOT NULL DEFAULT ''
  )`).run();
  const raise: RaiseRecord = {
    companyName: "Acme Robotics, Inc.", companyDomain: null, roundType: "seed", roundInferred: true,
    amountUsd: 3_000_000, announcedOn: "2026-12-10", sourceKind: "form_d",
    sourceUrl: "https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml",
    evidenceUrl: "https://www.sec.gov/Archives/edgar/data/1/primary_doc.xml",
    investors: [], industry: "Other Technology", region: "CA", country: "US", confidence: 70,
  };
  await persistRaises(db, [raise], "2026-12-10T00:00:00.000Z");
  const { id } = (await db.prepare("SELECT id FROM raises").first<{ id: string }>())!;
  const row = { raiseId: id, companyName: raise.companyName, domain: "acmerobotics.ai", websiteUrl: "https://acmerobotics.ai/", queue: true };

  const first = await attachRaiseDomains(db, [row], "2026-12-21T00:00:00.000Z");
  assert.deepEqual(first, { raisesUpdated: 1, queued: 1 });
  const second = await attachRaiseDomains(db, [{ ...row, domain: "other.com", websiteUrl: "https://other.com/", queue: false }, row], "2026-12-22T00:00:00.000Z");
  assert.deepEqual(second, { raisesUpdated: 0, queued: 0 });

  const stored = await db.prepare("SELECT company_domain, company_key, evidence_json FROM raises WHERE id=?").bind(id)
    .first<{ company_domain: string; company_key: string; evidence_json: string }>();
  assert.equal(stored!.company_domain, "acmerobotics.ai");
  assert.equal(stored!.company_key, "acmerobotics.ai");
  assert.deepEqual(JSON.parse(stored!.evidence_json), [raise.evidenceUrl, "https://acmerobotics.ai/"]);

  // A row discovery already advanced keeps its status.
  await db.prepare("UPDATE discovery_queue SET status='active'").run();
  await attachRaiseDomains(db, [row], "2026-12-23T00:00:00.000Z");
  const queue = await db.prepare("SELECT id, normalized_domain, status, first_discovered_at FROM discovery_queue").all();
  assert.deepEqual(queue.results, [{ id: discoveryCandidateId("acmerobotics.ai"), normalized_domain: "acmerobotics.ai", status: "active", first_discovered_at: "2026-12-21T00:00:00.000Z" }]);
  // The id matches lib/discovery.ts hashId("candidate", domain): FNV-1a over the domain.
  assert.match(discoveryCandidateId("acmerobotics.ai"), /^candidate_[0-9a-z]+$/);
});

test("homepage evidence: only with the switch on and only when the source has no reuse terms", async () => {
  const { homepageEvidenceAllowed } = await import("../lib/radar/domain-resolve");
  assert.equal(homepageEvidenceAllowed("news", "https://finsmes.com/x", undefined), false);
  assert.equal(homepageEvidenceAllowed("news", "https://finsmes.com/x", "on"), true);
  assert.equal(homepageEvidenceAllowed("news", "https://techcrunch.com/x", "on"), false);
  assert.equal(homepageEvidenceAllowed("form_d", "https://www.sec.gov/x", "on"), false);
});

test("raisesWithDomainToQueue keeps recent US/Canada raises with a domain, one per domain", async () => {
  const { raisesWithDomainToQueue } = await import("../lib/radar/domain-resolve");
  const now = Date.parse("2026-12-22T00:00:00Z");
  const base = { country: "US" as const, confidence: 90 };
  const picked = raisesWithDomainToQueue([
    { ...base, companyName: "Acme", companyDomain: "acme.com", announcedOn: "2026-12-20" },
    { ...base, companyName: "Acme Inc", companyDomain: "acme.com", announcedOn: "2026-12-01" },
    { ...base, companyName: "Old", companyDomain: "old.com", announcedOn: "2026-06-01" },
    { ...base, companyName: "None", companyDomain: null, announcedOn: "2026-12-21" },
    { ...base, companyName: "Low", companyDomain: "low.com", announcedOn: "2026-12-21", confidence: 40 },
  ], { now });
  assert.deepEqual(picked.map((raise) => raise.companyDomain), ["acme.com"]);
});

test("Ashby board website is a second path for a raise domain, only when the board names the company", async () => {
  const { ashbyNameSlugs, ashbyWebsiteForName } = await import("../lib/radar/domain-resolve");
  assert.deepEqual(ashbyNameSlugs("Acme Robotics, Inc."), ["acmerobotics", "acme-robotics"]);
  assert.deepEqual(ashbyNameSlugs("Notion Labs Inc"), ["notionlabs", "notion-labs", "notion"]);
  const orgs: Record<string, { name: string; website: string } | null> = {
    notionlabs: null,
    "notion-labs": null,
    notion: { name: "Notion", website: "https://www.notion.so" },
  };
  const lookup = async (slug: string) => orgs[slug] ?? null;
  assert.equal(await ashbyWebsiteForName("Notion Labs Inc", fetch, lookup), "https://www.notion.so/");
  const other = async () => ({ name: "Totally Different Co", website: "https://different.com" });
  assert.equal(await ashbyWebsiteForName("Notion Labs Inc", fetch, other), null);
  const platform = async () => ({ name: "Notion", website: "https://www.linkedin.com/company/notion" });
  assert.equal(await ashbyWebsiteForName("Notion Labs Inc", fetch, platform), null);
});

test("a one-word raise name gets no guessed domain, only an evidence domain", async () => {
  const { resolveRaiseDomain } = await import("../lib/radar/domain-resolve");
  const page = '<html><head><title>Sterling</title></head><body>Sterling</body></html>';
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
    return new Response(page, { status: 200, headers: { "content-type": "text/html" } });
  }) as typeof fetch;
  const guessed = await resolveRaiseDomain({ companyName: "Sterling Inc." }, fetcher);
  assert.equal(guessed.domain, null);
  assert.ok(guessed.tried.every((item) => item.reason === "one_word_name_needs_evidence"));
  const off = await resolveRaiseDomain({ companyName: "Space 11 Corp." }, fetcher, { evidenceOnly: true });
  assert.equal(off.domain, null);
  assert.ok(off.tried.every((item) => item.reason === "guess_is_off"));
  const evidenced = await resolveRaiseDomain({ companyName: "Sterling Inc.", evidence: ["https://www.sterlingbio.com/news"] }, fetcher);
  assert.equal(evidenced.domain, "sterlingbio.com");
});
