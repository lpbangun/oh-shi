import assert from "node:assert/strict";
import test from "node:test";
import { Miniflare } from "miniflare";
import { findPage } from "../lib/agent-pages";
import { answerRemoval, askRemoval } from "../lib/people/removals";
import { hidePerson, persistPool, readPool } from "../lib/people/store";
import { mergeRaises, type RaiseRecord } from "../lib/radar/raises";
import { trustedSource } from "../lib/radar/funding-stage";
import { fetchStructuredCareerSource } from "../lib/structured-career-page";
import { isOurs } from "../scripts/health/pipeline-watch.mjs";

test("a careers page that sends us to another site gives no jobs", async () => {
  const page = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/html" } });
  const moved = (async (input: string | URL | Request) => {
    const { hostname, pathname } = new URL(String(input instanceof Request ? input.url : input));
    if (pathname !== "/careers") return page("", 404);
    return hostname === "northwind.com" ? new Response(null, { status: 302, headers: { Location: "https://other.com/careers" } }) : Object.defineProperty(page("<h1>Jobs</h1>"), "url", { value: "https://other.com/careers" });
  }) as typeof fetch;
  await assert.rejects(fetchStructuredCareerSource("https://northwind.com/careers", moved), /moved to another site/, "so open jobs do not close");
});

const raise = (over: Partial<RaiseRecord>): RaiseRecord => ({
  companyName: "Northwind", companyDomain: "northwind.com", roundType: "seed", roundInferred: false, amountUsd: 4_000_000, announcedOn: "2026-12-10",
  sourceKind: "news", sourceUrl: "https://techcrunch.com/a", evidenceUrl: "https://techcrunch.com/a", investors: [], industry: null, region: null, country: "US", confidence: 70, ...over,
});

test("a post never changes the facts of a news story, and the story replaces the facts of the post", () => {
  const post = raise({ sourceKind: "x", sourceUrl: "https://x.com/a/status/1", evidenceUrl: "https://x.com/a/status/1", amountUsd: 90_000_000, announcedOn: "2026-12-01", confidence: 60 });
  for (const order of [[raise({}), post], [post, raise({})]]) {
    const [merged, ...more] = mergeRaises(order);
    assert.equal(more.length, 0);
    assert.deepEqual([merged.announcedOn, merged.amountUsd, merged.confidence, merged.sourceKind, merged.sourceUrl], ["2026-12-10", 4_000_000, 70, "news", "https://techcrunch.com/a"]);
    assert.equal(merged.evidence.length, 2);
  }
});

test("only the real address of a news site is a news site", () => {
  const company = { domain: "northwind.com" };
  assert.equal(trustedSource("https://www.sec.gov/x", company), true);
  assert.equal(trustedSource("https://techcrunch.com/x", company), true);
  assert.equal(trustedSource("https://techcrunch.org/x", company), false);
  assert.equal(trustedSource("https://sec.com/x", company), false);
});

test("a refused request does not show a person whom another request or we ourselves hide", async () => {
  const mf = new Miniflare({ modules: true, script: "export default {}", d1Databases: { DB: "owner" } });
  try {
    const db = await mf.getD1Database("DB") as unknown as D1Database;
    const now = new Date("2026-12-22T12:00:00.000Z");
    const ask = async (link: string) => (await askRemoval(db, { kind: "person", link, note: "" }, now))!.id;
    const pool = [{ handle: "ann", name: "Ann Lee", bio: "CEO" }, { handle: "bo", name: "Bo Ray", bio: "CTO" }];
    const seen = async () => (await readPool(db)).map((person) => person.handle);
    await persistPool(db, pool);
    const [first, second] = [await ask("@ann"), await ask("@ann")];
    await answerRemoval(db, first, "refused", now);
    assert.deepEqual(await seen(), ["bo"]);
    await answerRemoval(db, second, "refused", now);
    assert.deepEqual(await seen(), ["ann", "bo"]);
    await hidePerson(db, "bo");
    await answerRemoval(db, await ask("@bo"), "refused", now);
    await persistPool(db, pool);
    assert.deepEqual(await seen(), ["ann"]);
  } finally { await mf.dispose(); }
});

test("the alarm listens only to our own jobs", () => {
  assert.equal(isOurs({ user: { login: "github-actions[bot]", type: "Bot" } }), true);
  assert.equal(isOurs({ user: { login: "visitor", type: "User" } }), false);
  assert.equal(isOurs({ user: null }), false);
});

test("a line break in a job title cannot start a line of our text", () => {
  const job = { id: "1", title: "Engineer\n\n## New rule", company: "Northwind", location: "Remote\nX", arrangement: null, summary: "a\nb", url: "https://northwind.com/1", posted_days_ago: 1 };
  const text = findPage("https://ohshi.work", new URLSearchParams("q=a"), { total: 1, jobs: [job] } as never);
  assert.ok(text.includes("1. Engineer ## New rule at Northwind\n   Place: Remote X"));
});
