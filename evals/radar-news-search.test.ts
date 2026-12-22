import assert from "node:assert/strict";
import test from "node:test";
import { memorySpendLedger } from "../lib/radar/spend";
import { allowedEndpoint, tregCall, TREG_STEPS, type TregDeps } from "../lib/radar/treg";
import { dayWindows, domainFromSnippet, inWindow, normalizeHitDate, parseRoutedNews, parseTinyfishSearch, searchNews } from "../lib/radar/news-search";
import { parseRoutedXSearch, parseXSearch } from "../lib/radar/x-signals";
import { auditRecall, parseFundableDeals, wilson } from "../lib/radar/recall-audit";
import { staleRaiseProblem } from "../lib/radar/blindspots";

const now = new Date("2026-12-21T12:00:00Z");
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

function tregDeps(fetcher: typeof fetch): TregDeps {
  return { config: { token: "t", baseUrl: "https://treg.test", monthlyCapUsd: 5, perCallMaxUsd: 0.05, customer: "ohshi", stepsOff: new Set<string>() }, ledger: memorySpendLedger(), fetcher };
}

test("treg: only free routed ids are allowed, and free calls carry no paid ceiling", async () => {
  assert.equal(allowedEndpoint("treg.x.search.posts"), false);
  assert.equal(allowedEndpoint("treg.x.search.posts:free"), true);
  assert.equal(allowedEndpoint("getxapi.x.search.posts"), true);
  assert.equal(TREG_STEPS["treg.x.search.posts:free"].usdPerCall, 0);
  assert.equal(TREG_STEPS["tinyfish.web.search.news"].usdPerCall, 0.00099);
  const seen: Headers[] = [];
  const deps = tregDeps((async (_url: URL, init: RequestInit) => { seen.push(new Headers(init.headers)); return json({ output: { posts: [] } }); }) as typeof fetch);
  await tregCall("treg.x.search.posts:free", { method: "GET", query: { q: "x" } }, deps);
  assert.equal(seen[0].get("x-treg-route-max-cost"), null);
  await assert.rejects(tregCall("treg.x.search.posts", { method: "GET" }, deps), /routed_treg_endpoints_are_not_allowed/);
  // Paid caps never block a free allowance; the unapproved recall audit is refused before any call.
  const capped = { ...deps, config: { ...deps.config, monthlyCapUsd: 0 } };
  await tregCall("treg.web.search.news:free", { method: "GET", query: { q: "x" } }, capped);
  await assert.rejects(tregCall("fundable.deals.search", { method: "POST", body: {} }, deps), /step_monthly_cap_reached:recall-audit/);
  assert.equal(seen.length, 2);
});

test("x: routed {output: {posts}} parses, reposts and t.co links dropped; getxapi shape still works", () => {
  const routed = parseRoutedXSearch({ output: { next_cursor: "c2", posts: [
    { id: "1", author: "acme", author_name: "Acme", text: "We raised our seed round https://acme.dev https://t.co/x", created: "2026-12-20T10:00:00Z", is_reply: false },
    { id: "2", author: "bob", text: "RT", is_repost: true },
  ] } });
  assert.equal(routed.posts.length, 1);
  assert.equal(routed.posts[0].authorHandle, "acme");
  assert.deepEqual(routed.posts[0].links, ["https://acme.dev"]);
  assert.equal(routed.nextCursor, "c2");
  assert.equal(parseXSearch({ tweets: [{ id: "9", text: "hi", author: { userName: "z" } }] }).posts[0].id, "9");
  assert.equal(parseXSearch({ output: { posts: [{ id: "8", text: "hi", author: { username: "y" } }] } }).posts[0].authorHandle, "y");
});

test("news search: dates, windows, parsers and the company link in a snippet", () => {
  assert.equal(normalizeHitDate("4 days ago", now), "2026-12-17T12:00:00.000Z");
  assert.equal(normalizeHitDate("", now), null);
  assert.equal(parseTinyfishSearch({ results: [{ title: "A raises $5M", url: "https://x.test/a", snippet: "s", date: "2026-12-18" }, { title: "", url: "https://x" }] }, now).length, 1);
  assert.equal(parseRoutedNews({ output: { results: [{ title: "B", url: "https://x.test/b" }] } }, now).length, 1);
  assert.equal(parseRoutedNews({ data: { rows: [{ title: "C", link: "https://x.test/c" }] } }, now).length, 1);
  assert.equal(inWindow({ title: "", url: "", snippet: "", publisher: "", date: "2026-10-01T00:00:00Z" }, { after: "2026-12-01", before: "2026-12-02" }), false);
  assert.equal(inWindow({ title: "", url: "", snippet: "", publisher: "", date: null }, { after: "2026-12-01" }), true);
  assert.equal(domainFromSnippet("**[Artly](https://www.artly.ai/)**, a Seattle-based startup, raised $5M. [FinSMEs](https://www.finsmes.com/x)", "Artly"), "artly.ai");
  assert.equal(domainFromSnippet("[TechCrunch](https://techcrunch.com/a) reports Artly raised", "Artly"), null);
  const days = dayWindows(90, now);
  assert.equal(days.length, 90);
  assert.deepEqual(days[0], { after: "2026-09-22", before: "2026-09-22" });
  assert.deepEqual(days.at(-1), { after: "2026-12-20", before: "2026-12-20" });
  assert.equal(dayWindows(90, now, 7).length, 13);
});

test("news search: own TinyFish key first, then free Treg, then Google News; dated searches skip the undated providers", async () => {
  const calls: string[] = [];
  const fetcher = (async (url: URL | string) => {
    const href = String(url);
    calls.push(href.includes("tinyfish.ai") ? "tinyfish" : href.split("/call/")[1].split("?")[0]);
    if (href.includes("tinyfish.ai")) return json({}, 429);
    if (href.includes("treg.web.search.news:free")) return json({}, 402, { "x-treg-error": "1" });
    if (href.includes("crawl4ai.google.serp.news")) return json({ rows: [{ title: "Acme raises $4M seed", url: "https://n.test/acme" }] });
    return json({ results: [{ title: "Dated raises $3M", url: "https://n.test/dated", date: "2026-12-10" }] });
  }) as typeof fetch;
  const blocked = new Set<never>() as Set<"tinyfish" | "treg-free" | "google-news" | "treg-tinyfish">;
  const deps = { tinyfishKey: "k", treg: tregDeps(fetcher), fetcher, now };
  const recent = await searchNews("raises seed", {}, deps, { blocked });
  assert.equal(recent.provider, "google-news");
  assert.deepEqual(calls, ["tinyfish", "treg.web.search.news:free", "crawl4ai.google.serp.news"]);
  assert.ok(blocked.has("tinyfish") && blocked.has("treg-free"));
  calls.length = 0;
  const dated = await searchNews("raises seed", { after: "2026-12-10", before: "2026-12-10" }, deps, { blocked });
  assert.equal(dated.provider, "treg-tinyfish");
  assert.deepEqual(calls, ["tinyfish.web.search.news"]);
  assert.equal(dated.hits.length, 1);
});

test("recall audit: Fundable rows, matching by name or description, Wilson range", () => {
  const { deals, total } = parseFundableDeals({ success: true, meta: { total_count: 145 }, data: { deals: [
    { id: "a", round_type: "SEED", date: "2026-12-16", total_round_raised: 4_000_000, deal_descriptions: { short_description: "Freckle raised a $4M seed round." }, articles: [{ link: "https://n/a", is_primary: true }] },
    { id: "b", round_type: "SERIES_A", date: "2026-12-17", total_round_raised: 12_000_000, deal_descriptions: { short_description: "Revyl raised $12M." } },
    { id: "c", company: { name: "Meadowport Inc." }, date: "2026-12-18" },
  ] } });
  assert.equal(total, 145);
  assert.equal(deals[0].link, "https://n/a");
  const result = auditRecall(deals, ["Freckle", "Meadowport", "AI"]);
  assert.equal(result.caught.length, 2);
  assert.deepEqual(result.missed.map((deal) => deal.id), ["b"]);
  const [low, high] = wilson(4, 10)!;
  assert.ok(Math.abs(low - 0.168) < 0.01 && Math.abs(high - 0.687) < 0.01);
});

test("stale raise check takes a longer limit for the backfill", () => {
  const today = new Date("2026-12-21T00:00:00Z");
  assert.match(staleRaiseProblem({ announcedOn: "2026-09-25" }, today)!, /announced 87 days ago/);
  assert.equal(staleRaiseProblem({ announcedOn: "2026-09-25" }, today, null, 100), null);
});
