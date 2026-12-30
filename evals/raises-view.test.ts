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
const { formatAmount, hiringStatusFrom, hiringStatusText, roundLabel, sourceLabel } = await import("../lib/raises-view");
hooks.deregister();

test("hiringStatusFrom reads tracker status and tolerates missing or broken data", () => {
  assert.deepEqual(hiringStatusFrom(null, null), { kind: "unknown" });
  assert.deepEqual(hiringStatusFrom("", 3), { kind: "unknown" });
  assert.deepEqual(hiringStatusFrom("{broken", 3), { kind: "unknown" });
  assert.deepEqual(hiringStatusFrom("null", 3), { kind: "unknown" });
  assert.deepEqual(hiringStatusFrom('{"status":"hiring"}', 0), { kind: "hiring", openRoles: 0 });
  assert.deepEqual(hiringStatusFrom('{"status":"hiring"}', null), { kind: "hiring", openRoles: null });
  assert.deepEqual(hiringStatusFrom('{"status":"hiring"}', 7), { kind: "hiring", openRoles: 7 });
  assert.deepEqual(hiringStatusFrom('{"status":"quiet"}', 7), { kind: "quiet" });
  assert.deepEqual(
    hiringStatusFrom('{"status":"expected","window":{"start":"2027-01-10","likely":"2027-02-01","end":"2027-03-20"}}', null),
    { kind: "expected", start: "2027-01-10", end: "2027-03-20" },
  );
  assert.deepEqual(hiringStatusFrom('{"status":"expected"}', 2), { kind: "unknown" });
  assert.deepEqual(hiringStatusFrom('{"status":"no_recent_raise"}', 2), { kind: "unknown" });
});

test("hiringStatusText writes each status and counts roles", () => {
  assert.equal(hiringStatusText({ kind: "hiring", openRoles: 3 }), "Hiring now, 3 open roles");
  assert.equal(hiringStatusText({ kind: "hiring", openRoles: 1 }), "Hiring now, 1 open role");
  assert.equal(hiringStatusText({ kind: "hiring", openRoles: 0 }), "Hiring now");
  assert.equal(hiringStatusText({ kind: "hiring", openRoles: null }), "Hiring now");
  assert.equal(hiringStatusText({ kind: "expected", start: "2027-01-10", end: "2027-03-20" }),
    "Likely posts between 2027-01-10 and 2027-03-20");
  assert.equal(hiringStatusText({ kind: "quiet" }), "Quiet");
  assert.equal(hiringStatusText({ kind: "unknown" }), "No job board found yet");
});

test("formatAmount writes dollars in thousands, millions and billions", () => {
  assert.equal(formatAmount(null), "Undisclosed");
  assert.equal(formatAmount(0), "Undisclosed");
  assert.equal(formatAmount(750_000), "$750K");
  assert.equal(formatAmount(999_000), "$999K");
  assert.equal(formatAmount(999_499), "$999K");
  assert.equal(formatAmount(999_500), "$1M");
  assert.equal(formatAmount(999_999), "$1M");
  assert.equal(formatAmount(1_000_000), "$1M");
  assert.equal(formatAmount(2_500_000), "$2.5M");
  assert.equal(formatAmount(999_000_000), "$999M");
  assert.equal(formatAmount(999_900_000), "$999.9M");
  assert.equal(formatAmount(999_950_000), "$1B");
  assert.equal(formatAmount(999_999_999), "$1B");
  assert.equal(formatAmount(1_000_000_000), "$1B");
  assert.equal(formatAmount(1_250_000_000), "$1.25B");
  assert.equal(formatAmount(3_000_000_000), "$3B");
});

test("roundLabel and sourceLabel name known values and humanize unknown ones", () => {
  const rounds: Array<[string, string]> = [
    ["pre_seed", "Pre-seed"], ["seed", "Seed"], ["series_a", "Series A"], ["series_b", "Series B"],
    ["series_c", "Series C"], ["series_d_plus", "Series D+"], ["growth", "Growth"], ["ipo", "IPO"],
    ["unknown", "Unknown"], ["series_e", "series e"],
  ];
  for (const [value, label] of rounds) assert.equal(roundLabel(value), label, value);
  const sources: Array<[string, string]> = [
    ["form_d", "SEC Form D"], ["news", "News"], ["x", "X post"], ["treg_feed", "Funding feed"],
    ["press_release", "press release"],
  ];
  for (const [value, label] of sources) assert.equal(sourceLabel(value), label, value);
});
