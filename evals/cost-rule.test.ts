import assert from "node:assert/strict";
import test from "node:test";

test("the Treg job index cannot spend outside the caps", async () => {
  const { tregJobIndexAdapter, TREG_JOB_INDEX_ENDPOINT } = await import("../lib/sources/adapters");
  const { TREG_STEPS } = await import("../lib/radar/treg");
  assert.equal(TREG_JOB_INDEX_ENDPOINT in TREG_STEPS, false);
  let called = 0;
  const fetcher = (async () => { called += 1; return new Response("{}"); }) as typeof fetch;
  const company = { name: "Acme", domain: "acme.ai", websiteUrl: "https://acme.ai/" };
  const noLedger = await tregJobIndexAdapter.find(company as never, { env: { TREG_TOKEN: "x" }, fetcher, spend: { usd: 0, capUsd: 1 } } as never);
  assert.equal(noLedger.costUsd, 0);
  assert.equal(called, 0);
});
