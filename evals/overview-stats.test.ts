import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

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
const { dayMonth, familyGroup, formatEt } = await import("../lib/home/overview-stats");
hooks.deregister();

test("home role families group into engineering, GTM, product and everything else", () => {
  assert.deepEqual(
    ["Engineering", "GTM", "Product", "Data and research", "People operations", "Operations", "Other", "Unknown family"].map(familyGroup),
    ["eng", "gtm", "product", "product", "other", "other", "other", "other"],
  );
});

test("home overview dates use UTC day-months and US Eastern clock times", () => {
  assert.equal(dayMonth("2026-12-28"), "28 Dec");
  assert.equal(dayMonth("2026-12-29T01:30:00Z"), "29 Dec");
  assert.equal(dayMonth("not-a-date"), "");
  assert.equal(formatEt("2026-12-28T06:03:00Z"), "1:03 AM");
  assert.equal(formatEt("2026-07-04T04:05:00Z"), "12:05 AM");
  assert.equal(formatEt("2026-12-28T17:00:00Z"), "12:00 PM");
  assert.equal(formatEt(null), null);
  assert.equal(formatEt(""), null);
  assert.equal(formatEt("not-a-time"), null);
});
