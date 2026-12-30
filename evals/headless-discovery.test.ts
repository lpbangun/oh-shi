import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { Miniflare } from "miniflare";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript," + encodeURIComponent(
          "export const env = {}; export const exports = {}; export function waitUntil() {}",
        ),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const workers = await import("cloudflare:workers");
const {
  HEADLESS_QUEUE_MAX, HEADLESS_RECHECK_DAYS, HEADLESS_RESULTS_MAX,
  headlessQueue, parseHeadlessResults,
} = await import("../lib/headless-discovery");
hooks.deregister();

const domain = "northwind-labs.example";

test("browser results are accepted only as an object with a results array", () => {
  for (const body of [null, undefined, "results", 7, [], {}, { results: null }, { results: {} }, { results: "northwind" }]) {
    assert.equal(parseHeadlessResults(body), null);
  }
  for (const item of [null, "northwind", 7, []]) {
    assert.equal(parseHeadlessResults({ results: [item] }), null, String(item));
  }
  assert.deepEqual(parseHeadlessResults({ results: [] }), []);
});

test("browser results read a valid domain and lowercase it, with empty optional fields", () => {
  assert.deepEqual(parseHeadlessResults({ results: [{ domain: "a.co" }] }), [
    { domain: "a.co", evidenceUrls: [], structuredUrl: null, pages: [], error: null },
  ]);
  assert.equal(parseHeadlessResults({ results: [{ domain: "Northwind-Labs.Example" }] })?.[0].domain, "northwind-labs.example");
  const longest = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
  assert.equal(longest.length, 253);
  assert.equal(parseHeadlessResults({ results: [{ domain: longest }] })?.[0].domain, longest);
});

test("browser results refuse a missing or malformed domain, one thing wrong at a time", () => {
  assert.equal(parseHeadlessResults({ results: [{}] }), null, "missing");
  for (const bad of [null, 123, "", "ab", "a".repeat(254), "north_wind.example", "north wind.example", "https://northwind.example"]) {
    assert.equal(parseHeadlessResults({ results: [{ domain: bad }] }), null, String(bad));
  }
});

test("browser result links keep only https strings shorter than 2000 characters", () => {
  const valid = "https://jobs.northwind-labs.example/openings";
  const padded = (length: number) => `https://${domain}/`.padEnd(length, "a");
  const longAccepted = padded(1999);
  for (const bad of ["http://jobs.northwind-labs.example/openings", "ftp://jobs.northwind-labs.example/openings", "javascript:alert(1)", "/careers", "not a url", "", 42, null, longAccepted + "a"]) {
    const [result] = parseHeadlessResults({ results: [{ domain, evidenceUrls: [valid, bad] }] })!;
    assert.deepEqual(result.evidenceUrls, [valid], String(bad).slice(0, 80));
  }
  const [result] = parseHeadlessResults({ results: [{ domain, evidenceUrls: [valid, longAccepted] }] })!;
  assert.deepEqual(result.evidenceUrls, [valid, longAccepted]);
});

test("browser result structured and page links follow the https string rule and page cap", () => {
  const valid = "https://northwind-labs.example/careers";
  assert.equal(parseHeadlessResults({ results: [{ domain, structuredUrl: valid }] })?.[0].structuredUrl, valid);
  for (const bad of ["http://northwind-labs.example/careers", 7, ["https://northwind-labs.example/careers"], `https://${domain}/${"a".repeat(2000)}`]) {
    assert.equal(parseHeadlessResults({ results: [{ domain, structuredUrl: bad }] })?.[0].structuredUrl, null, String(bad).slice(0, 80));
  }
  const pages = Array.from({ length: 7 }, (_, index) => `https://${domain}/page/${index}`);
  const result = parseHeadlessResults({ results: [{ domain, pages }] })?.[0];
  assert.deepEqual(result?.pages, pages.slice(0, 5));
});

test("browser result lists and error text stay within their limits", () => {
  const urls = Array.from({ length: 22 }, (_, index) => `https://${domain}/job/${index}`);
  const result = parseHeadlessResults({ results: [{ domain, evidenceUrls: urls, error: "x".repeat(400) }] })?.[0];
  assert.deepEqual(result?.evidenceUrls, urls.slice(0, 20));
  assert.equal(result?.error, "x".repeat(300));
  const wrongType = parseHeadlessResults({ results: [{ domain, error: 123 }] })?.[0];
  assert.equal(wrongType?.error, null);
});

test("browser results accept at most 25 items", () => {
  assert.equal(HEADLESS_RESULTS_MAX, 25);
  const results = Array.from({ length: 25 }, (_, index) => ({ domain: `company-${index}.example` }));
  assert.equal(parseHeadlessResults({ results })?.length, 25);
  assert.equal(parseHeadlessResults({ results: [...results, { domain: "company-25.example" }] }), null);
});

test("headless queue returns permitted candidates due again oldest first and caps the batch at 500", async (t) => {
  const now = new Date("2026-12-30T12:00:00.000Z");
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    compatibilityDate: "2026-05-22",
    d1Databases: { DB: "headless-discovery" },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  (workers.env as unknown as { DB?: D1Database }).DB = db;
  assert.deepEqual(await headlessQueue(db, 10, now), []);

  type Over = {
    status?: string; outcome?: string | null; attemptedAt?: string | null;
    permission?: string | null; careersUrl?: string | null; checkedAt?: string | null; reviewStatus?: string | null;
  };
  const add = async (id: string, over: Over = {}) => {
    const host = `${id}.headless.example`;
    const attemptedAt = over.attemptedAt === undefined ? "2026-12-01T00:00:00.000Z" : over.attemptedAt;
    await db.prepare(`INSERT INTO discovery_queue (id, normalized_domain, company_name, website_url, status, first_discovered_at, last_attempted_at, last_outcome)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, host, `${id} Headless`, `https://${host}/`, over.status ?? "needs_review", "2026-11-01T00:00:00.000Z", attemptedAt, over.outcome === undefined ? "no_ats_detected" : over.outcome).run();
    if (over.careersUrl !== null) {
      await db.prepare(`INSERT INTO startup_domains (canonical_domain, company_name, website_url, careers_url, first_seen_at, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(host, `${id} Headless`, `https://${host}/`, over.careersUrl ?? `https://${host}/careers`, "2026-11-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z").run();
    }
    const permission = over.permission === undefined ? "permitted" : over.permission;
    if (permission) {
      await db.prepare(`INSERT INTO startup_domain_evidence (canonical_domain, source_kind, source_id, source_classification, evidence_url, permission_status, observed_at)
        VALUES (?, 'test', ?, 'official', ?, ?, ?)`)
        .bind(host, id, `https://${host}/`, permission, "2026-11-01T00:00:00.000Z").run();
    }
    if (over.checkedAt) {
      await db.prepare("INSERT INTO headless_discovery_attempts (domain, checked_at, outcome, detail_json) VALUES (?, ?, 'no_board_found', '{}')")
        .bind(host, over.checkedAt).run();
    }
    if (over.reviewStatus) {
      await db.prepare(`INSERT INTO discovery_candidate_reviews (batch_id, candidate_id, status, company_name, normalized_domain, website_url)
        VALUES ('batch-test', ?, ?, ?, ?, ?)`)
        .bind(id, over.reviewStatus, `${id} Headless`, host, `https://${host}/`).run();
    }
  };

  await add("aurora", { attemptedAt: null });
  await add("birch", { status: "unsupported", outcome: "unsupported", attemptedAt: "2026-12-03T00:00:00.000Z" });
  await add("cedar", { attemptedAt: "2026-12-04T00:00:00.000Z", checkedAt: "2026-12-16T11:59:59.999Z" });
  await add("dogwood", { attemptedAt: "2026-12-05T00:00:00.000Z", reviewStatus: "rejected" });
  await add("elm", { attemptedAt: "2026-12-05T00:00:00.000Z", reviewStatus: "activated" });
  await add("fir", { outcome: "unsupported", attemptedAt: "2026-12-05T00:00:00.000Z" });
  await add("grove", { attemptedAt: "2026-12-06T00:00:00.000Z", careersUrl: null });

  await add("blocked-discovered", { status: "discovered" });
  await add("blocked-active", { status: "active" });
  await add("blocked-rejected", { status: "rejected" });
  await add("blocked-no-openings", { outcome: "no_us_openings" });
  await add("blocked-ambiguous", { outcome: "ambiguous" });
  await add("blocked-no-outcome", { outcome: null });
  await add("blocked-no-permission", { permission: null });
  await add("blocked-awaiting", { permission: "awaiting_permission" });
  await add("blocked-recent", { checkedAt: "2026-12-20T00:00:00.000Z" });
  await add("blocked-review", { reviewStatus: "queued" });

  const rows = await headlessQueue(db, 20, now);
  assert.deepEqual(rows.map((row) => row.domain), [
    "aurora.headless.example", "birch.headless.example", "cedar.headless.example",
    "dogwood.headless.example", "elm.headless.example", "fir.headless.example", "grove.headless.example",
  ]);
  assert.deepEqual(rows[0], {
    domain: "aurora.headless.example",
    companyName: "aurora Headless",
    websiteUrl: "https://aurora.headless.example/",
    careersUrl: "https://aurora.headless.example/careers",
    lastAttemptedAt: null,
  });
  assert.equal(rows.at(-1)?.careersUrl, null);
  assert.deepEqual((await headlessQueue(db, 3, now)).map((row) => row.domain), [
    "aurora.headless.example", "birch.headless.example", "cedar.headless.example",
  ]);
  assert.equal(HEADLESS_RECHECK_DAYS, 14);
  assert.equal(HEADLESS_QUEUE_MAX, 500);

  await db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 505)
    INSERT INTO discovery_queue (id, normalized_domain, company_name, website_url, status, first_discovered_at, last_attempted_at, last_outcome)
    SELECT 'bulk-' || n, 'bulk-' || n || '.headless.example', 'bulk ' || n || ' Headless',
      'https://bulk-' || n || '.headless.example/', 'needs_review', '2026-11-01T00:00:00.000Z',
      '2026-12-10T00:00:00.000Z', 'no_ats_detected' FROM seq`).run();
  await db.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < 505)
    INSERT INTO startup_domain_evidence (canonical_domain, source_kind, source_id, source_classification, evidence_url, permission_status, observed_at)
    SELECT 'bulk-' || n || '.headless.example', 'test', 'bulk-' || n, 'official',
      'https://bulk-' || n || '.headless.example/', 'permitted', '2026-11-01T00:00:00.000Z' FROM seq`).run();
  assert.equal((await headlessQueue(db, 999, now)).length, 500);
});
