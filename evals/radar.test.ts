import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Miniflare } from "miniflare";
import { amountUsdFromText, mergeRaises, roundFromAmount, roundTypeFromText, type RaiseRecord } from "../lib/radar/raises";
import { formDToRaise, parseDailyFormIndex, parseFormD, primaryDocUrl } from "../lib/radar/form-d";
import { classifyByRules, classifyPosts, parseGetXApiSearch } from "../lib/radar/x-signals";
import { isUsCanadaLocation, parseLinkedInJobs, parseScrapeCreatorsCompany, postingsForCompany, repeatTargets, socialProfilesFromHtml } from "../lib/radar/linkedin";
import { completeJson, isDeepSeekPeak, llmConfigFromEnv, memoryLlmCache, parseJsonReply } from "../lib/radar/llm";
import { memorySpendLedger, totalCapFromEnv } from "../lib/radar/spend";
import { openRunLedger } from "../scripts/radar/ledger";
import { TregBudgetExceeded, tregCall, tregConfigFromEnv, freeCallsAgainAt, TregCallError, waitForFreeCalls } from "../lib/radar/treg";
import { buildTimingModel, expectedTracker, ghostTracker } from "../lib/radar/trackers";
import { RADAR_SCHEMA_STATEMENTS } from "../lib/radar/schema-sql";
import { listRecentRaises, monthSpend, persistRaises, persistTrackers, readTracker, recordSpend, listTrackers } from "../lib/radar/store";
import { LAST_STOP } from "../lib/raise-rounds";

const raise = (overrides: Partial<RaiseRecord>): RaiseRecord => ({
  companyName: "Acme Robotics, Inc.", companyDomain: null, roundType: "seed", roundInferred: true,
  amountUsd: 4_000_000, announcedOn: "2026-11-20", sourceKind: "form_d",
  sourceUrl: "https://www.sec.gov/a", evidenceUrl: "https://www.sec.gov/a", investors: [],
  industry: "Other Technology", region: "CA", country: "US", confidence: 70, ...overrides,
});

test("raise text parsing reads amounts and rounds", () => {
  assert.equal(amountUsdFromText("Acme raises $14M Series A"), 14_000_000);
  assert.equal(amountUsdFromText("a $1.2 billion round"), 1_200_000_000);
  assert.equal(amountUsdFromText("raised €20m"), null);
  assert.equal(roundTypeFromText("Acme closes $3M pre-seed"), "pre_seed");
  assert.equal(roundTypeFromText("Series B led by Index"), "series_b");
  assert.equal(roundFromAmount(4_000_000), "seed");
  assert.equal(roundFromAmount(null), "unknown");
});

test("a Form D filing and a news story about one round merge into one raise", () => {
  const merged = mergeRaises([
    raise({}),
    raise({ companyName: "Acme Robotics", companyDomain: "acmerobotics.com", roundType: "seed", roundInferred: false,
      amountUsd: 4_500_000, announcedOn: "2026-11-24", sourceKind: "news", sourceUrl: "https://techcrunch.com/x",
      evidenceUrl: "https://techcrunch.com/x", investors: ["Example Ventures"], confidence: 60 }),
    raise({ companyName: "Other Co", announcedOn: "2026-11-01" }),
  ]);
  assert.equal(merged.length, 2);
  const acme = merged.find((item) => item.companyDomain === "acmerobotics.com")!;
  assert.equal(acme.announcedOn, "2026-11-20");
  assert.equal(acme.roundInferred, false);
  assert.equal(acme.amountUsd, 4_000_000, "Form D outranks news on amount");
  assert.deepEqual(acme.evidence.length, 2);
  assert.deepEqual(acme.investors, ["Example Ventures"]);
});

test("Form D index and XML become a US raise; funds and amendments are dropped", () => {
  const index = parseDailyFormIndex([
    "Form Type   Company Name        CIK         Date Filed  File Name",
    "D           ACME ROBOTICS INC   1999999     20261120    edgar/data/1999999/0001999999-26-000001.txt",
    "10-K        BIGCO               123         20261120    edgar/data/123/0000000123-26-000001.txt",
  ].join("\n"));
  assert.equal(index.length, 1);
  assert.equal(primaryDocUrl(index[0]), "https://www.sec.gov/Archives/edgar/data/1999999/000199999926000001/primary_doc.xml");
  const xml = `<edgarSubmission><primaryIssuer><entityName>Acme Robotics Inc</entityName>
    <issuerAddress><stateOrCountry>CA</stateOrCountry></issuerAddress><entityType>Corporation</entityType>
    <yearOfInc><value>2023</value></yearOfInc></primaryIssuer><offeringData><industryGroup>
    <industryGroupType>Other Technology</industryGroupType></industryGroup>
    <typesOfSecuritiesOffered><isEquityType>true</isEquityType></typesOfSecuritiesOffered>
    <dateOfFirstSale><value>2026-11-10</value></dateOfFirstSale>
    <offeringSalesAmounts><totalOfferingAmount>5000000</totalOfferingAmount><totalAmountSold>4000000</totalAmountSold></offeringSalesAmounts>
    </offeringData></edgarSubmission>`;
  const filing = parseFormD(xml);
  assert.equal(filing.yearOfInc, 2023);
  assert.equal(filing.dateOfFirstSale, "2026-11-10");
  const parsed = formDToRaise(filing, { filedOn: "2026-11-20", url: "https://sec.example/doc", currentYear: 2026 });
  assert.equal(parsed?.roundType, "seed");
  assert.equal(parsed?.roundInferred, true);
  assert.equal(parsed?.country, "US");
  assert.equal(formDToRaise({ ...filing, industryGroup: "Pooled Investment Fund" }, { filedOn: "2026-11-20", url: "u", currentYear: 2026 }), null);
  assert.equal(formDToRaise({ ...filing, isAmendment: true }, { filedOn: "2026-11-20", url: "u", currentYear: 2026 }), null);
  assert.equal(formDToRaise({ ...filing, state: "A6" }, { filedOn: "2026-11-20", url: "u", currentYear: 2026 })?.country, "CA");
});

const tweetPayload = {
  has_more: true, next_cursor: "abc",
  tweets: [
    { id: "1", text: "We're hiring a founding engineer! Apply: https://jobs.ashbyhq.com/acme", createdAt: "Tue Dec 08 22:31:03 +0000 2026",
      entities: { urls: [{ expanded_url: "https://jobs.ashbyhq.com/acme" }] }, author: { userName: "acme", name: "Acme", website: "https://acme.ai" } },
    { id: "2", text: "Great weather today", createdAt: "Tue Dec 08 22:31:03 +0000 2026", author: { userName: "bob", name: "Bob" } },
    { id: "3", text: "Thrilled: we raised a $6M seed led by Example to grow the team", createdAt: "Tue Dec 08 22:31:03 +0000 2026", author: { userName: "zed", name: "Zed Labs", website: "https://zedlabs.com" } },
    { id: "4", text: "reply", isReply: true, author: { userName: "x" } },
  ],
};

test("X search parsing, rules pass and batched LLM classification", async () => {
  const { posts, nextCursor } = parseGetXApiSearch(tweetPayload);
  assert.equal(posts.length, 4);
  assert.equal(nextCursor, "abc");
  assert.equal(classifyByRules(posts[0])?.kind, "hiring");
  assert.equal(classifyByRules(posts[1])?.kind, "other");
  assert.equal(classifyByRules(posts[2]), null, "raise posts go to the LLM");
  let calls = 0;
  const fetcher = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "deepseek-flash");
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ posts: [{ id: "3", kind: "raise", roles: [], company: "Zed Labs", confidence: 88 }] }) } }],
      usage: { prompt_tokens: 1000, completion_tokens: 100 },
    });
  }) as typeof fetch;
  const ledger = memorySpendLedger();
  const cache = memoryLlmCache();
  const deps = { config: llmConfigFromEnv({ LLM_API_KEY: "test-key" }), cache, ledger, fetcher };
  const labels = await classifyPosts(posts, deps);
  assert.equal(labels.get("3")?.kind, "raise");
  assert.equal(calls, 1);
  await classifyPosts(posts, deps);
  assert.equal(calls, 1, "second run is served from cache");
  assert.ok(ledger.entries[0].usd > 0);
});

test("LLM layer falls back without a key, over budget, and on garbage", async () => {
  const job = { task: "t", system: "s", user: "u", validate: (value: unknown) => (value as { ok?: boolean })?.ok ? value : null };
  assert.equal(llmConfigFromEnv({ LLM_API_KEY: "k", LLM_MONTHLY_BUDGET_USD: "" })!.monthlyBudgetUsd, 8, "empty GitHub variable means unset");
  const noKey = await completeJson(job, { config: null, cache: memoryLlmCache(), ledger: memorySpendLedger() });
  assert.equal(noKey.reason, "no_key");
  const config = llmConfigFromEnv({ LLM_API_KEY: "k", LLM_MONTHLY_BUDGET_USD: "1" });
  const over = await completeJson(job, { config, cache: memoryLlmCache(), ledger: memorySpendLedger({ llm: 1 }) });
  assert.equal(over.reason, "budget");
  const garbage = await completeJson(job, { config, cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: "nope" } }] })) as typeof fetch });
  assert.equal(garbage.reason, "invalid_output");
  assert.deepEqual(parseJsonReply("```json\n{\"a\":1}\n```"), { a: 1 });
  const openRouter = llmConfigFromEnv({ LLM_API_KEY: "sk-or-v1-test" })!;
  assert.equal(openRouter.baseUrl, "https://openrouter.ai/api/v1");
  assert.equal(openRouter.models.fast, "deepseek/deepseek-v4.1-flash-1214");
  assert.equal(openRouter.reasoningEffort, "max");
  let routed: Record<string, unknown> = {};
  let seen = 0;
  let reasoningTokens = 0;
  await completeJson(job, { config: openRouter, cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
      assert.equal(String(url), "https://openrouter.ai/api/v1/chat/completions");
      routed = JSON.parse(String(init?.body));
      return Response.json({ provider: "DeepInfra", choices: [{ message: { content: "{\"ok\":true}" } }],
        usage: { prompt_tokens: 100, completion_tokens: 900, cost: 0.00021, completion_tokens_details: { reasoning_tokens: 880 } } });
    }) as typeof fetch, onUsage: (item) => { seen = item.costUsd; reasoningTokens = item.reasoningTokens; } });
  assert.deepEqual(routed.provider, { sort: "price", ignore: ["baidu"] });
  assert.deepEqual(routed.reasoning, { effort: "max", exclude: true });
  assert.equal(routed.max_tokens, 800 + 12_000, "reasoning gets headroom");
  assert.equal(seen, 0.00021, "reported cost wins over list prices");
  assert.equal(reasoningTokens, 880);
  const flat = llmConfigFromEnv({ LLM_API_KEY: "sk-or-v1-test", LLM_REASONING_EFFORT: "none" })!;
  assert.equal(flat.reasoningEffort, "none");
  const asked: Array<{ model: string; reasoning: unknown }> = [];
  const refuse = (async (_url: string | URL | Request, init?: RequestInit) => {
    asked.push(JSON.parse(String(init?.body)));
    return new Response("busy", { status: 503 });
  }) as typeof fetch;
  await completeJson({ ...job, effort: "low" }, { config: openRouter, cache: memoryLlmCache(), ledger: memorySpendLedger(), fetcher: refuse });
  assert.deepEqual(asked.map((item) => [item.model, item.reasoning]), [
    ["deepseek/deepseek-v4.1-flash-1214", { effort: "low", exclude: true }],
    ["tencent/hy4.1-flash", { effort: "none" }],
    ["deepseek/deepseek-v4.1-flash-1017", { effort: "low", exclude: true }],
  ], "the task sets the level, the next maker is asked first, and Hy4.1 never thinks");
  assert.equal(isDeepSeekPeak(new Date("2026-12-10T07:00:00Z")), true);
  assert.equal(isDeepSeekPeak(new Date("2026-12-12T07:00:00Z")), false, "weekend is off-peak");
});

test("Treg client sends ceilings, records cost and refuses past the monthly cap", async () => {
  assert.equal(tregConfigFromEnv({}), null);
  const config = tregConfigFromEnv({ TREG_TOKEN: "tok", TREG_MONTHLY_CAP_USD: "5" })!;
  let seen: Headers | null = null;
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    seen = new Headers(init?.headers);
    assert.match(String(url), /\/call\/getxapi\.x\.search\.posts\?q=from%3Aacme/);
    return new Response(JSON.stringify(tweetPayload), { headers: { "x-treg-cost-micro": "330", "content-type": "application/json" } });
  }) as typeof fetch;
  const ledger = memorySpendLedger();
  const result = await tregCall("getxapi.x.search.posts", { method: "GET", query: { q: "from:acme" } }, { config, ledger, fetcher });
  assert.equal(result.costUsd, 0.00033);
  assert.equal(seen!.get("x-treg-token"), "tok");
  assert.ok(Number(seen!.get("x-treg-route-max-cost")) <= 0.01);
  assert.match(seen!.get("x-treg-meta") || "", /^customer=/);
  await assert.rejects(
    tregCall("getxapi.x.search.posts", { method: "GET", query: { q: "x" } }, { config, ledger: memorySpendLedger({ treg: 5 }), fetcher }),
    TregBudgetExceeded,
  );
  await assert.rejects(tregCall("treg.x.search.posts", { method: "GET" }, { config, ledger, fetcher }), /routed/);
  // A free call carries no tag and no cost ceiling (Treg answers 400 sponsored_unsupported otherwise).
  let freeSeen: Headers | null = null;
  let freeRequest: unknown = null;
  const freeFetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    freeRequest = { url: String(url), method: init?.method, body: JSON.parse(String(init?.body)) };
    freeSeen = new Headers(init?.headers);
    return new Response(JSON.stringify({ output: { posts: [] } }), { headers: { "x-treg-cost-micro": "0", "content-type": "application/json" } });
  }) as typeof fetch;
  await tregCall("treg.x.search.posts:free", { method: "GET", query: { q: "hiring" } }, { config, ledger, fetcher: freeFetcher });
  assert.deepEqual(freeRequest, { url: "https://treg.to/call/treg.x.search.posts:free", method: "POST", body: { q: "hiring" } }, "a routed id reads only a JSON body");
  assert.equal(freeSeen!.get("x-treg-meta"), null);
  assert.equal(freeSeen!.get("x-treg-route-max-cost"), null);
  assert.equal(freeSeen!.get("x-treg-token"), "tok");
});

test("the hourly limit of free calls gives a time to wait for", async () => {
  const now = new Date("2026-12-26T23:47:00Z");
  const answer = (time: string) => `{"message":"Your team has used its free calls for this hour. More at ${time} UTC (13m from now); do not retry"}`;
  assert.equal(freeCallsAgainAt(answer("23:59"), now)?.toISOString(), "2026-12-26T23:59:00.000Z");
  const next = freeCallsAgainAt(answer("00:00"), now)!;
  assert.equal(next.toISOString(), "2026-12-27T00:00:00.000Z");
  assert.equal(freeCallsAgainAt("used its free calls for today"), null);
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  const error = new TregCallError(429, "sponsored_refused", true, next);
  assert.equal(await waitForFreeCalls(error, next.getTime() + 60_000, sleep, now.getTime()), true);
  assert.deepEqual(waits, [13 * 60_000 + 20_000]);
  assert.equal(await waitForFreeCalls(error, next.getTime(), sleep, now.getTime()), false, "never past the deadline");
  assert.equal(await waitForFreeCalls(new TregCallError(429, "x", true), Infinity, sleep), false);
});

test("Paid calls stop at the shared cap, at the step cap and at an off switch", async () => {
  const x = "getxapi.x.search.posts";
  const env = { TREG_TOKEN: "tok" };
  const never = (async () => { throw new Error("must not be called"); }) as typeof fetch;
  const refused = (endpoint: string, config: Record<string, string>, ledger: ReturnType<typeof memorySpendLedger>, reason: RegExp) =>
    assert.rejects(tregCall(endpoint, { method: "GET" }, { config: tregConfigFromEnv({ ...env, ...config })!, ledger, fetcher: never }), reason);
  assert.equal(totalCapFromEnv({}), 10);
  assert.equal(totalCapFromEnv({ PAID_MONTHLY_CAP_USD: "" }), 10, "empty GitHub variable means unset");
  assert.equal(totalCapFromEnv({ PAID_MONTHLY_CAP_USD: "0" }), 0);
  assert.ok(tregConfigFromEnv(env)!.monthlyCapUsd + llmConfigFromEnv({ LLM_API_KEY: "k" })!.monthlyBudgetUsd <= totalCapFromEnv({}), "the default AI and Treg limits fit inside the shared cap");
  assert.equal(totalCapFromEnv({ PAID_MONTHLY_CAP_USD: "$10" }), 0, "an unreadable cap stops paid calls");
  await refused(x, {}, memorySpendLedger({ llm: 2, treg: 1 }, 3), /paid_monthly_cap_reached/);
  await refused(x, { TREG_MONTHLY_CAP_USD: "0" }, memorySpendLedger(), /treg_monthly_cap_reached/);
  await refused(x, {}, memorySpendLedger({ treg: 1, byProvider: [{ provider: x, usd: 1 }] }), /step_monthly_cap_reached:x-search/);
  await refused(x, { PAID_STEPS_OFF: "llm, X-search" }, memorySpendLedger(), /paid_step_off:x-search/);
  await refused("new.vendor.endpoint", {}, memorySpendLedger(), /paid_endpoint_not_registered/);

  const job = { task: "t", system: "s", user: "u", validate: (value: unknown) => value };
  const config = llmConfigFromEnv({ LLM_API_KEY: "k" });
  const over = await completeJson(job, { config, cache: memoryLlmCache(), ledger: memorySpendLedger({ llm: 1, treg: 2 }, 3), fetcher: never });
  assert.equal(over.reason, "budget", "Treg spend counts against the AI calls too");
  assert.equal(llmConfigFromEnv({ LLM_API_KEY: "k", PAID_STEPS_OFF: "llm" }), null);
});

test("Run ledger opens with the stored spend, saves during the run, and blocks paid calls when it cannot read", async () => {
  const saved: Array<{ run_key: string; records: Array<{ provider: string; usd: number; units: number }> }> = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("part=spend")) return Response.json({ totals: { llm: 1, treg: 0.5 }, byProvider: [{ provider: "m", usd: 1 }] });
    saved.push(JSON.parse(String(init?.body)));
    return Response.json({ stored: 1 });
  }) as typeof fetch;
  const env = { OH_SHI_BASE_URL: "https://app.test/", OH_SHI_INGEST_TOKEN: "t", PAID_MONTHLY_CAP_USD: "4" };
  const ledger = await openRunLedger({ runKey: "run-ledger-1", env, saveEvery: 2, fetcher });
  assert.equal(await ledger.spentTotal(), 1.5);
  assert.equal(ledger.totalCapUsd, 4);
  for (let call = 0; call < 3; call += 1) await ledger.record({ kind: "llm", provider: "m", usd: 0.25, units: 1 });
  assert.deepEqual(saved.map((item) => item.records[0].usd), [0.5], "saved before the run ends");
  await ledger.save();
  assert.equal(saved[1].run_key, saved[0].run_key, "same key, so the app replaces the row");
  assert.equal(saved[1].records[0].usd, 0.75, "only this run's spend, not the opening total");
  assert.equal(await ledger.spentOnProvider("m"), 1.75);
  const blind = await openRunLedger({ runKey: "run-ledger-2", env, fetcher: (async () => new Response("", { status: 500 })) as typeof fetch });
  assert.equal(await blind.spentTotal(), Number.POSITIVE_INFINITY);
});

test("LinkedIn and headcount parsing keep only the searched employer", () => {
  const postings = parseLinkedInJobs({ rows: [
    { job_id: "1", company: "Acme Robotics", title: "Founding Engineer", location: "San Francisco, CA", posted_on: "2026-12-01", url: "https://www.linkedin.com/jobs/view/1?trk=x" },
    { job_id: "2", company: "Acme Staffing LLC", title: "Engineer", location: "Remote", url: "https://www.linkedin.com/jobs/view/2" },
    { job_id: "3", company: "Acme", title: "x", location: "x", url: "https://evil.example/3" },
  ] });
  assert.equal(postings.length, 2);
  assert.equal(postings[0].url, "https://www.linkedin.com/jobs/view/1");
  assert.equal(postingsForCompany(postings, "Acme Robotics, Inc.").length, 1);
  assert.equal(isUsCanadaLocation("Toronto, ON"), true);
  assert.equal(isUsCanadaLocation("Berlin, Germany"), false);
  assert.equal(parseScrapeCreatorsCompany({ success: true, employeeCount: 42, url: "https://linkedin.com/company/acme", name: "Acme" })?.employeeCount, 42);
  assert.equal(parseScrapeCreatorsCompany({ success: false }), null);
  assert.deepEqual(socialProfilesFromHtml(`<a href="https://twitter.com/intent/tweet">s</a><a href="https://x.com/acmehq">x</a><a href="https://www.linkedin.com/company/acme-robotics/">li</a>`),
    { xHandle: "acmehq", linkedinUrl: "https://www.linkedin.com/company/acme-robotics" });
});

test("repeatTargets keeps one role per company and place, cleans its query and rotates by week", () => {
  const rows = [
    { company: "Lumora Works", domain: "lumora.example", title: "Support Engineer (New York, NY)", place: "New York, NY", id: "1", note: "" },
    { company: "Lumora Works", domain: "lumora.example", title: "Support Engineer (Toronto, ON)", place: "Toronto, ON", id: "2", note: "" },
  ];
  const one = repeatTargets(rows, 10, 0);
  assert.equal(one.length, 1, "two rows of the same role in different places are one target");
  assert.equal(one[0].title, "Support Engineer (New York, NY)");

  const longTitle = `Senior "Platform" Engineer ${'x'.repeat(100)}`;
  const quoted = repeatTargets([{ company: 'Fablio "Labs"', domain: "fablio.example", title: longTitle }], 10, 0)[0];
  assert.equal(quoted.query, `"Fablio Labs" ${longTitle.replace(/"/g, "").slice(0, 80)}`);
  assert.equal(quoted.query.includes('"', 1 + quoted.company.length), false, "no quotes in the title part");
  assert.equal(quoted.query.length, '"Fablio Labs" '.length + 80, "title is cut to 80 characters");

  const roles = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"].map((title) => ({ company: "Quibble Systems", domain: "quibble.example", title }));
  assert.deepEqual(repeatTargets(roles, 2, 0).map((item) => item.title), ["Alpha", "Bravo"]);
  assert.deepEqual(repeatTargets(roles, 2, 1).map((item) => item.title), ["Charlie", "Delta"]);
  assert.deepEqual(repeatTargets(roles, 2, 2).map((item) => item.title), ["Echo", "Alpha"]);
  assert.deepEqual(repeatTargets(roles, 0, 0), []);
  assert.deepEqual(repeatTargets([{ company: "", domain: "empty.example", title: "Engineer" }, { company: "Empty Title", domain: "empty.example", title: " - " }, { company: "No Domain", domain: " ", title: "Engineer" }], 10, 0), []);
});

test("Expected tracker shrinks sparse groups toward round priors and labels its basis", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const empty = buildTimingModel([]);
  const prior = expectedTracker({ raise: { announcedOn: "2026-12-01", roundType: "seed" }, industry: "Fintech", firstPostingAfterRaise: null, now, model: empty });
  assert.equal(prior.status, "expected");
  assert.equal(prior.basis, "prior (assumption)");
  assert.equal(prior.window?.likely, "2026-12-31");
  const observations = Array.from({ length: 30 }, (_, index) => ({ industry: "Fintech", roundType: "seed" as const, days: 10 + (index % 5) }));
  const fast = buildTimingModel(observations);
  const informed = expectedTracker({ raise: { announcedOn: "2026-12-01", roundType: "seed" }, industry: "Fintech", firstPostingAfterRaise: null, now, model: fast });
  assert.match(informed.basis, /industry\+round \(n=30\)/);
  assert.ok(informed.window!.likely < prior.window!.likely, "data pulls the window earlier");
  assert.equal(informed.confidence, "high");
  const quiet = expectedTracker({ raise: { announcedOn: "2026-08-01", roundType: "series_a" }, industry: "x", firstPostingAfterRaise: null, now, model: empty });
  assert.equal(quiet.status, "quiet");
  const hiring = expectedTracker({ raise: { announcedOn: "2026-12-01", roundType: "seed" }, industry: "x", firstPostingAfterRaise: "2026-12-05", now, model: empty });
  assert.equal(hiring.status, "hiring");
  assert.equal(expectedTracker({ raise: null, industry: "x", firstPostingAfterRaise: null, now, model: empty }).status, "no_recent_raise");
});

test("ghost tracker scores staleness with receipts and needs enough roles", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const job = (id: string, title: string, firstSeenAt: string, status: "open" | "closed" = "open", closedAt: string | null = null) =>
    ({ id, title, url: `https://jobs.example/${id}`, status, firstSeenAt, closedAt });
  assert.equal(ghostTracker([job("1", "A", "2026-12-01T00:00:00Z")], [], now).label, "insufficient data");
  const fresh = ghostTracker([job("1", "A", "2026-12-01T00:00:00Z"), job("2", "B", "2026-11-25T00:00:00Z"), job("3", "C", "2026-12-05T00:00:00Z")], [], now);
  assert.equal(fresh.label, "fresh");
  const stale = ghostTracker([
    job("1", "Senior Backend Engineer", "2026-05-01T00:00:00Z"),
    job("2", "Account Executive", "2026-06-01T00:00:00Z"),
    job("3", "Designer", "2026-07-01T00:00:00Z"),
    job("4", "Backend Engineer", "2026-07-10T00:00:00Z", "closed", "2026-07-01T00:00:00Z"),
    job("5", "Backend Engineer", "2026-07-15T00:00:00Z"),
  ], [{ observedOn: "2026-06-01", employeeCount: 12 }, { observedOn: "2026-12-01", employeeCount: 11 }], now);
  assert.equal(stale.label, "stale-heavy");
  assert.ok(stale.score! >= 50);
  assert.ok(stale.receipts.some((receipt) => receipt.metric === "headcount_vs_openings"));
  assert.ok(stale.receipts.find((receipt) => receipt.metric === "reposts_180_days")!.value as number >= 1);
});

test("radar migration matches the bootstrap schema and the D1 store round-trips", async (t) => {
  const migration = await readFile("drizzle/0015_radar.sql", "utf8");
  for (const statement of RADAR_SCHEMA_STATEMENTS) assert.ok(migration.includes(statement), statement.slice(0, 60));
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "radar" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS companies (id TEXT, domain TEXT, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS jobs (id TEXT, company_id TEXT, title TEXT, status TEXT, posting_kind TEXT)"),
  ]);
  await persistRaises(db, [raise({})], "2026-12-01T00:00:00Z");
  const second = await persistRaises(db, [raise({ companyName: "Acme Robotics", companyDomain: "acmerobotics.com", roundInferred: false, sourceKind: "news", sourceUrl: "https://n/x", evidenceUrl: "https://n/x", announcedOn: "2026-11-22" })], "2026-12-02T00:00:00Z");
  assert.equal(second.mergedWithExisting, 1);
  const listed = await listRecentRaises(db, { days: 30, limit: 10, offset: 0, now: new Date("2026-12-10T00:00:00Z") });
  assert.equal(listed.length, 1, "a later story about the same round does not duplicate it");
  assert.equal(listed[0].company_domain, "acmerobotics.com");
  assert.equal(listed[0].evidence.length, 2);
  await persistTrackers(db, [{ companyDomain: "acmerobotics.com", companyName: "Acme", modelVersion: "v1",
    expected: { status: "expected", window: { start: "2026-12-05", likely: "2026-12-20", end: "2027-01-10" } },
    roles: { roles: [] }, ghost: { score: 30, label: "mixed" } }]);
  assert.equal((await readTracker(db, "acmerobotics.com"))?.expected.status, "expected");
  assert.equal((await listTrackers(db, { view: "posting_age", limit: 5, offset: 0 })).length, 1);
  await recordSpend(db, "run-1", [{ kind: "treg", provider: "getxapi.x.search.posts", usd: 0.0033, units: 10 }], new Date("2026-12-10T00:00:00Z"));
  await recordSpend(db, "run-1", [{ kind: "treg", provider: "getxapi.x.search.posts", usd: 0.0033, units: 10 }], new Date("2026-12-10T00:00:00Z"));
  const spend = await monthSpend(db, new Date("2026-12-10T00:00:00Z"));
  assert.equal(spend.totals.treg, 0.0033, "replaying a run does not double count");
  assert.deepEqual([spend.recent.length, spend.recent[0].usd, spend.recent[0].at], [1, 0.0033, "2026-12-10T00:00:00.000Z"]);
});

test("listRecentRaises filters by round range, named rounds and wrong guesses", async (t) => {
  const miniflare = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", compatibilityDate: "2026-05-22", d1Databases: { DB: "raise-rounds" } });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database("DB") as unknown as D1Database;
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS companies (id TEXT, domain TEXT, stage TEXT, latest_funding_label TEXT, latest_funding_date TEXT)"),
    db.prepare("CREATE TABLE IF NOT EXISTS jobs (id TEXT, company_id TEXT, title TEXT, status TEXT, posting_kind TEXT)"),
    db.prepare("INSERT INTO companies (id, domain, stage) VALUES ('late', 'late.example', 'Series D')"),
  ]);
  const item = (id: string, companyName: string, roundType: RaiseRecord["roundType"], roundInferred: boolean, domain: string) =>
    raise({ id, companyName, companyDomain: domain, roundType, roundInferred, announcedOn: "2026-12-01", sourceKind: "news", sourceUrl: `https://news.example/${id}`, evidenceUrl: `https://news.example/${id}` });
  await persistRaises(db, [
    item("pre", "Pre Co", "pre_seed", false, "pre.example"),
    item("seed", "Seed Co", "seed", false, "seed.example"),
    item("a", "A Co", "series_a", false, "a.example"),
    item("best", "B Est Co", "series_b", true, "best.example"),
    item("c", "C Co", "series_c", false, "c.example"),
    item("d", "D Co", "series_d_plus", false, "d.example"),
    item("growth", "Growth Co", "growth", false, "growth.example"),
    item("ipo", "IPO Co", "ipo", false, "ipo.example"),
    item("unknown", "Unknown Co", "unknown", false, "unknown.example"),
    item("wrong", "Wrong Guess Co", "series_a", true, "late.example"),
  ], "2026-12-01T00:00:00Z");
  const now = new Date("2026-12-10T00:00:00Z");
  const names = async (options: Partial<Parameters<typeof listRecentRaises>[1]> = {}) =>
    (await listRecentRaises(db, { days: 30, limit: 50, offset: 0, now, ...options })).map((row) => row.company_name).sort();
  assert.deepEqual(await names({ rounds: { from: 1, to: 2 } }), ["A Co", "Seed Co"]);
  assert.deepEqual(await names({ rounds: { from: LAST_STOP, to: LAST_STOP } }), ["D Co", "Growth Co", "IPO Co"]);
  assert.equal((await names({ rounds: { from: 0, to: LAST_STOP } })).includes("Unknown Co"), false, "an unknown round is in no range");
  assert.deepEqual(await names({ rounds: { from: 3, to: 3 } }), ["B Est Co"], "a range includes an estimated round");
  assert.deepEqual(await names({ rounds: { from: 3, to: 3 }, named: true }), [], "named drops an estimated round");
  assert.equal((await names({ named: true })).includes("B Est Co"), false);
  assert.deepEqual(await names({ rounds: { from: 2, to: 2 } }), ["A Co"], "a wrong guess is in no range");
});

test("news headlines: funds and descriptors are dropped, LLM verdict wins when present", async () => {
  const { companyFromHeadlineRules, headlineToRaise } = await import("../lib/radar/news");
  assert.equal(companyFromHeadlineRules("Khosla Ventures files to raise $6B across new funds"), null);
  assert.equal(companyFromHeadlineRules("AI rollup startup Aries Global raises $500M"), "Aries Global");
  assert.equal(companyFromHeadlineRules("Acme raises $12M Series A"), "Acme");
  const item = { title: "T. Rowe Price raises $880M for growth fund", link: "https://news.example/a", pubDate: "Thu, 04 Dec 2026 10:00:00 GMT", description: "" };
  const deps = { config: llmConfigFromEnv({ LLM_API_KEY: "k" }), cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: '{"is_startup_round":false,"company":null,"round":"unknown","amount_usd":0}' } }] })) as typeof fetch };
  assert.equal((await headlineToRaise(item, "https://feed", deps, new Date())).raise, null);
  const startup = { ...item, title: "Fintech startup Ledgerly raises $8M seed round" };
  const yes = { ...deps, cache: memoryLlmCache(), fetcher: (async () => Response.json({ choices: [{ message: { content: '{"is_startup_round":true,"company":"Ledgerly","round":"seed","amount_usd":8000000}' } }] })) as typeof fetch };
  const result = await headlineToRaise(startup, "https://feed", yes, new Date());
  assert.equal(result.raise?.companyName, "Ledgerly");
  assert.equal(result.raise?.roundType, "seed");
  assert.equal(result.via, "llm");
});

test("LinkedIn name collisions need the LLM or a distinctive name", async () => {
  const { confirmEmployer } = await import("../lib/radar/linkedin");
  const postings = [{ jobId: "1", companyName: "Moss", title: "Fleet Safety Specialist", location: "Fort Lauderdale, FL", postedOn: null, url: "https://www.linkedin.com/jobs/view/1" }];
  const noLlm = { config: null, cache: memoryLlmCache(), ledger: memorySpendLedger() };
  assert.equal((await confirmEmployer({ name: "Moss", domain: "moss.dev" }, postings, noLlm)).accepted.length, 0);
  assert.equal((await confirmEmployer({ name: "Ledgerly", domain: "ledgerly.com" }, postings, noLlm)).accepted.length, 1);
  const llm = { config: llmConfigFromEnv({ LLM_API_KEY: "k" }), cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: '{"same":false}' } }] })) as typeof fetch };
  const verdict = await confirmEmployer({ name: "Ledgerly", domain: "ledgerly.com", description: "Accounting API" }, postings, llm);
  assert.equal(verdict.accepted.length, 0);
  assert.equal(verdict.via, "llm");
});

test("probe-4 fixes: EFTS listing, confidence scale, founder domains, US/CA filter, sane rounds", async () => {
  const { parseEftsFormD, primaryDocUrl } = await import("../lib/radar/form-d");
  const { confidence100, outsideUsCanada } = await import("../lib/radar/x-signals");
  const { saneRound } = await import("../lib/radar/news");
  const page = parseEftsFormD({ hits: { total: { value: 2 }, hits: [
    { _id: "0001234567-26-000123:primary_doc.xml", _source: { ciks: ["0001234567"], display_names: ["Acme Robotics, Inc.  (CIK 0001234567)"], file_date: "2026-12-09", form: "D", adsh: "0001234567-26-000123" } },
    { _id: "0001234567-26-000123:other.xml", _source: { ciks: ["0001234567"], display_names: ["dup"], file_date: "2026-12-09", form: "D", adsh: "0001234567-26-000123" } },
  ] } });
  assert.equal(page.entries.length, 1);
  assert.equal(page.entries[0].companyName, "Acme Robotics, Inc.");
  assert.equal(primaryDocUrl(page.entries[0]), "https://www.sec.gov/Archives/edgar/data/1234567/000123456726000123/primary_doc.xml");
  assert.equal(confidence100(0.99), 99);
  assert.equal(confidence100(85), 85);
  assert.equal(outsideUsCanada("JP"), true);
  assert.equal(outsideUsCanada("CA"), false);
  assert.equal(outsideUsCanada(null), false, "unknown stays in");
  assert.deepEqual(saneRound("growth", 7_500_000), { round: "series_a", inferred: true });
  assert.deepEqual(saneRound("growth", 280_000_000), { round: "growth", inferred: false });
});

test("Form D name screen drops funds, SPVs, property and vineyard vehicles", async () => {
  const { likelyStartupName } = await import("../lib/radar/form-d");
  for (const name of ["Ritchie Creek Vines, LLC", "Bell Oak Land Venture LLC", "OS FUND I a Series of FOG Ventures Fund III LLC", "Jumeau Holdings, LLC", "UG Maple LP"]) {
    assert.equal(likelyStartupName(name), false, name);
  }
  for (const name of ["Atropos composites, Inc", "I BUILD X, INC.", "Runlayer, Inc."]) assert.equal(likelyStartupName(name), true, name);
});

test("health check fails broken sources and LLMs, warns on drift, and renders a hand-check report", async () => {
  const { checkHealth, renderReport } = await import("../lib/radar/health");
  const broken = checkHealth({ llmConfigured: true, llmCalls: 2, llmErrors: { "HTTP 402: no credits": 8 }, sources: { news: { seen: 0, kept: 0 }, "form-d": { seen: 0, kept: 0, error: "SEC refused" } } });
  assert.equal(broken.failures.length, 3, broken.failures.join("; "));
  const drifting = checkHealth({
    llmConfigured: true, llmCalls: 20, llmErrors: { "unparseable_output (finish=length): ": 1 },
    sources: { news: { seen: 90, kept: 8 }, "form-d": { seen: 40, kept: 6 } },
    formDMatched: 0,
  });
  assert.equal(drifting.failures.length, 0);
  assert.ok(drifting.warnings.some((line) => line.includes("ran out of tokens")));
  assert.ok(drifting.warnings.some((line) => line.includes("domain resolution")));
  const report = renderReport({ runKey: "r1", health: drifting, costUsd: 0.01, counters: { llmConfigured: true, llmCalls: 20, llmErrors: {}, sources: { news: { seen: 3, kept: 1 } } },
    audit: [{ task: "news", positive: true, text: "X raise @a: we raised | a seed" }, { task: "news", positive: false, text: "X other @b: hello" }, { task: "news", positive: false, text: "X other @c: hi" }] });
  assert.match(report, /\| ✅ \| X raise @a: we raised \\\| a seed \|/);
  assert.match(report, /1 kept, 2 dropped/);
});

test("raise second check holds back rejected and unanswered raises", async () => {
  const { verifyRaises } = await import("../lib/radar/verify");
  const raise = (companyName: string): RaiseRecord => ({ companyName, companyDomain: null, roundType: "seed", roundInferred: false, amountUsd: 5_000_000,
    announcedOn: "2026-12-10", sourceKind: "news", sourceUrl: "s", evidenceUrl: "e", investors: [], industry: null, region: null, country: null, confidence: 70 });
  const candidates = [{ raise: raise("Acme"), evidence: "Acme raises $5M seed" }, { raise: raise("Khosla Ventures"), evidence: "Khosla files to raise $6B fund" }, { raise: raise("Ghost"), evidence: "?" }];
  const config = llmConfigFromEnv({ LLM_API_KEY: "k", LLM_BASE_URL: "https://llm.test" })!;
  const verdicts = await verifyRaises(candidates, { config, cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: JSON.stringify({ items: [{ id: "0", ok: true }, { id: "1", ok: false, problem: "VC fund" }] }) } }] })) as typeof fetch });
  assert.deepEqual([...verdicts.values()].map((item) => item.ok), [true, false, false]);
  assert.equal(verdicts.get(candidates[2])!.problem, "second check gave no answer");
  const offline = await verifyRaises(candidates, { config: null, cache: memoryLlmCache(), ledger: memorySpendLedger() });
  assert.ok([...offline.values()].every((item) => item.ok && !item.checked), "without an LLM raises pass unchecked");
});

test("new-company flags catch funds, near-duplicates and same-run variants", async () => {
  const { newCompanyFlags } = await import("../lib/radar/verify");
  const raise = (companyName: string, sourceKind: RaiseRecord["sourceKind"] = "x"): RaiseRecord => ({ companyName, companyDomain: null, roundType: "seed", roundInferred: false, amountUsd: null,
    announcedOn: "2026-12-10", sourceKind, sourceUrl: "s", evidenceUrl: "e", investors: [], industry: null, region: null, country: null, confidence: 60 });
  const flags = newCompanyFlags([raise("Runlayr"), raise("Acme Capital Partners"), raise("Blynt AI"), raise("Blynt", "news"), raise("Harvey"), raise("Fresh Startup")],
    [{ name: "Runlayer", domain: "runlayer.com" }, { name: "Harvey", domain: "harvey.ai" }]);
  const byName = new Map(flags.map((item) => [item.name, item]));
  assert.ok(byName.get("Runlayr")!.flags.some((flag) => flag.includes("near-duplicate of Runlayer")));
  assert.ok(byName.get("Acme Capital Partners")!.flags.includes("looks like a fund or vehicle"));
  assert.ok(!byName.has("Harvey"), "known company is not new");
  assert.deepEqual(byName.get("Blynt AI")!.sources, ["x", "news"], "Blynt AI and Blynt normalize to one candidate");
  assert.deepEqual(byName.get("Fresh Startup")!.flags, []);
});

test("X hiring leads carry a strong/weak rating", async () => {
  const post = { id: "h1", url: "", text: "We're hiring a founding engineer at Acme: jobs.ashbyhq.com/acme", authorHandle: "acme", authorName: "Acme", authorBio: "", authorWebsite: null, postedAt: "2026-12-10T00:00:00Z", links: [], isReply: false };
  const config = llmConfigFromEnv({ LLM_API_KEY: "k", LLM_BASE_URL: "https://llm.test" })!;
  const labels = await classifyPosts([post, { ...post, id: "h2", authorHandle: "ops" }], { config, cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: JSON.stringify({ posts: [
      { id: "h1", kind: "hiring", company: "Acme", lead: "strong", lead_reason: "employer, role named" },
      { id: "h2", kind: "hiring", company: "Acme", lead: "strong?", lead_reason: "operator posting for clients" }] }) } }] })) as typeof fetch });
  assert.equal(labels.get("h1")!.lead, "strong");
  assert.equal(labels.get("h2")!.lead, "weak", "anything but an explicit strong is weak");
});

test("free blind-spot checks: stale rounds, raised without board, ghost sample, provider rates", async () => {
  const bs = await import("../lib/radar/blindspots");
  const now = new Date("2026-12-11T00:00:00Z");
  assert.equal(bs.staleRaiseProblem({ announcedOn: "2026-12-09" }, now), null);
  assert.match(bs.staleRaiseProblem({ announcedOn: "2026-08-01" }, now)!, /announced 132 days ago/);
  assert.match(bs.staleRaiseProblem({ announcedOn: "2026-12-09" }, now, "2024-06-01")!, /old round, late filing/);
  const noBoard = bs.raisedWithoutBoard([
    { name: "Acme", domain: "acme.com", careersUrl: "", openJobCount: 0, latestFundingDate: null },
    { name: "Board Co", domain: "board.co", careersUrl: "https://board.co/jobs", openJobCount: 3, latestFundingDate: null },
    { name: "Fresh", domain: "fresh.io", careersUrl: "", openJobCount: 0, latestFundingDate: "2026-12-05" },
  ], [{ companyDomain: "acme.com", announcedOn: "2026-11-01" }, { companyDomain: "board.co", announcedOn: "2026-11-01" }], now);
  assert.deepEqual(noBoard, ["Acme (acme.com), raised 40 days ago"]);
  const job = (id: string, firstSeenAt: string) => ({ id, companyDomain: "a.com", title: "Eng", status: "verified_open", firstSeenAt, publishedAt: null, closedAt: null, url: `https://jobs.ashbyhq.com/a/${id}` });
  const sample = bs.oldPostingSample([job("old1", "2026-06-01T00:00:00Z"), job("old2", "2026-07-01T00:00:00Z"), job("new", "2026-12-01T00:00:00Z")], now, 10, "seed");
  assert.deepEqual(sample.map((item) => item.id).sort(), ["old1", "old2"]);
  assert.equal(bs.postingStillLive(200, "https://jobs.ashbyhq.com/a/123", "https://jobs.ashbyhq.com/a/123", "Senior Engineer"), true);
  assert.equal(bs.postingStillLive(200, "https://jobs.ashbyhq.com/a/123", "https://jobs.ashbyhq.com/a", "Open roles"), false, "redirected to board");
  assert.equal(bs.postingStillLive(200, "https://x.co/j/1", "https://x.co/j/1", "This job is no longer available"), false);
  assert.equal(bs.postingStillLive(404, "https://x.co/j/1", "https://x.co/j/1", ""), false);
  const rates = bs.providerFailureRates({ Cheap4bit: 10, DeepInfra: 10 }, { "invalid_output [provider:Cheap4bit]": 4, "unparseable_output [provider:DeepInfra] (finish=stop): x": 1 });
  assert.deepEqual(rates.map((item) => [item.provider, item.failed]), [["Cheap4bit", 4], ["DeepInfra", 1]]);
});

test("roundup recall: extract deals, count what we caught, return US/Canada misses", async () => {
  const { isRoundup, extractRoundupDeals, roundupCoverage, articleText } = await import("../lib/radar/coverage");
  assert.equal(isRoundup("The Week's 10 Biggest Funding Rounds: Pair Of $3B AI Megadeals Lead Busy Lineup"), true);
  assert.equal(isRoundup("Lenora Health Raises $7.5M"), false);
  assert.equal(articleText("<html><nav>menu</nav><article><p>1. Runlayer &amp; co</p><script>x()</script></article></html>"), "1. Runlayer & co");
  const config = llmConfigFromEnv({ LLM_API_KEY: "k", LLM_BASE_URL: "https://llm.test" })!;
  const deals = await extractRoundupDeals("text", { config, cache: memoryLlmCache(), ledger: memorySpendLedger(),
    fetcher: (async () => Response.json({ choices: [{ message: { content: JSON.stringify({ deals: [
      { company: "Runlayer", amount_usd: 90e6, round: "series_b", country: "US", line: "Runlayer $90M B" },
      { company: "Payhawk", amount_usd: 280e6, round: "growth", country: "GB", line: "Payhawk $280M" },
      { company: "Nova Robotics", amount_usd: 40e6, round: "series_a", country: null, line: "Nova $40M A" }] }) } }] })) as typeof fetch });
  assert.equal(deals!.length, 3);
  const result = roundupCoverage(deals!, ["Runlayer, Inc."]);
  assert.equal(result.total, 2, "GB deal out of scope");
  assert.equal(result.outside, 1);
  assert.deepEqual(result.caught.map((deal) => deal.company), ["Runlayer"]);
  assert.deepEqual(result.missed.map((deal) => deal.company), ["Nova Robotics"]);
});

test("LinkedIn company profile gives HQ country", () => {
  const observation = parseScrapeCreatorsCompany({ success: true, name: "Shopify", url: "u", employeeCount: 29550, website: "https://www.shopify.com", location: { city: "Ottawa", state: "ON", country: "CA" } });
  assert.equal(observation!.country, "CA");
});

test("a backup model answers when the first one fails, and the failure is in the ledger", async () => {
  const job = { task: "t", system: "s", user: "u", validate: (value: unknown) => (value as { ok?: boolean })?.ok ? value : null };
  const config = llmConfigFromEnv({ LLM_API_KEY: "k", LLM_MODEL_FAST: "maker/a", LLM_MODEL_BACKUPS: "maker/a, other/b" })!;
  const run = async (answers: Record<string, Response>) => {
    const asked: string[] = [], ledger = memorySpendLedger();
    const result = await completeJson(job, { config, cache: memoryLlmCache(), ledger, fetcher: (async (_url: unknown, init: RequestInit) => {
      const { model } = JSON.parse(String(init.body)); asked.push(model); return answers[model];
    }) as unknown as typeof fetch });
    return { asked, value: result.value, reason: result.reason, failed: ledger.entries.filter((entry) => entry.provider.endsWith("(failed)")).map((entry) => entry.provider) };
  };
  const good = () => Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
  assert.deepEqual(await run({ "maker/a": good() }), { asked: ["maker/a"], value: { ok: true }, reason: undefined, failed: [] });
  assert.deepEqual(await run({ "maker/a": new Response("down", { status: 503 }), "other/b": good() }), { asked: ["maker/a", "other/b"], value: { ok: true }, reason: undefined, failed: ["maker/a (failed)"] });
  assert.deepEqual((await run({ "maker/a": new Response("no credit", { status: 402 }) })).asked, ["maker/a"], "an empty account stops every model");
  assert.deepEqual(llmConfigFromEnv({ LLM_API_KEY: "k" })!.backups, []);
  assert.equal(llmConfigFromEnv({ LLM_API_KEY: "sk-or-v1-test" })!.backups.length, 2);
});
