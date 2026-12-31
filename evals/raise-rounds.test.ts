import assert from "node:assert/strict";
import test from "node:test";
import {
  LAST_STOP, ROUND_STOPS, parseRoundRange, roundRange, roundRangeParams, roundRangeWords, roundsOf,
} from "../lib/raise-rounds";

test("the round stops are ordered, with all later rounds in the last stop", () => {
  assert.deepEqual(ROUND_STOPS.map((stop) => stop.key), ["pre_seed", "seed", "series_a", "series_b", "series_c", "series_d_plus"]);
  assert.equal(LAST_STOP, ROUND_STOPS.length - 1);
  assert.deepEqual(ROUND_STOPS[LAST_STOP].rounds, ["series_d_plus", "growth", "ipo"]);
});

test("roundRange rounds, clamps, swaps and leaves the full range as null", () => {
  assert.deepEqual(roundRange(1, 3), { from: 1, to: 3 });
  assert.deepEqual(roundRange(3, 3), { from: 3, to: 3 });
  assert.equal(roundRange(0, LAST_STOP), null);
  assert.equal(roundRange(LAST_STOP, 0), null);
  assert.deepEqual(roundRange(4, 1), { from: 1, to: 4 });
  assert.deepEqual(roundRange(-3, 9), null);
  assert.deepEqual(roundRange(-2, -1), { from: 0, to: 0 });
  assert.deepEqual(roundRange(8, 10), { from: LAST_STOP, to: LAST_STOP });
  assert.deepEqual(roundRange(1.4, 2.6), { from: 1, to: 3 });
  assert.deepEqual(roundRange(2.5, 2.5), { from: 3, to: 3 });
  assert.deepEqual(roundRange(-1.2, 1.4), { from: 0, to: 1 });
});

test("parseRoundRange reads keys, defaults missing or unknown ends, and swaps reversed keys", () => {
  assert.deepEqual(parseRoundRange({ round_from: "series_b", round_to: "series_c" }), { from: 3, to: 4 });
  assert.deepEqual(parseRoundRange({ round_from: "seed" }), { from: 1, to: LAST_STOP });
  assert.deepEqual(parseRoundRange({ round_to: "series_a" }), { from: 0, to: 2 });
  assert.deepEqual(parseRoundRange({ round_from: "unknown", round_to: "series_a" }), { from: 0, to: 2 });
  assert.deepEqual(parseRoundRange({ round_from: "seed", round_to: "unknown" }), { from: 1, to: LAST_STOP });
  assert.deepEqual(parseRoundRange({ round_from: "series_c", round_to: "seed" }), { from: 1, to: 4 });
  assert.deepEqual(parseRoundRange({ round_from: "growth", round_to: "series_c" }), { from: 0, to: 4 });
  assert.equal(parseRoundRange({ round_from: "pre_seed", round_to: "series_d_plus" }), null);
  assert.equal(parseRoundRange({ round_from: "unknown", round_to: "unknown" }), null);
  assert.equal(parseRoundRange({}), null);
});

test("parseRoundRange keeps the old stage addresses when neither key is known", () => {
  assert.deepEqual(parseRoundRange({ stage: "early" }), { from: 1, to: 2 });
  assert.deepEqual(parseRoundRange({ stage: "late" }), { from: 3, to: LAST_STOP });
  assert.equal(parseRoundRange({ stage: "all" }), null);
  assert.equal(parseRoundRange({ stage: "other" }), null);
  assert.equal(parseRoundRange({ stage: null }), null);
  assert.deepEqual(parseRoundRange({ round_from: "unknown", round_to: "unknown", stage: "early" }), { from: 1, to: 2 });
  assert.deepEqual(parseRoundRange({ round_from: null, round_to: null, stage: "late" }), { from: 3, to: LAST_STOP });
});

test("parseRoundRange gives round_from and round_to priority over stage", () => {
  assert.deepEqual(parseRoundRange({ round_from: "series_b", stage: "early" }), { from: 3, to: LAST_STOP });
  assert.deepEqual(parseRoundRange({ round_to: "series_c", stage: "late" }), { from: 0, to: 4 });
  assert.deepEqual(parseRoundRange({ round_from: "seed", round_to: "series_a", stage: "late" }), { from: 1, to: 2 });
  assert.deepEqual(parseRoundRange({ round_from: "series_b", round_to: "series_c", stage: "early" }), { from: 3, to: 4 });
  assert.equal(parseRoundRange({ round_from: "pre_seed", round_to: "series_d_plus", stage: "early" }), null);
});

test("roundRangeParams writes only ends that differ from the full range", () => {
  assert.deepEqual(roundRangeParams(null), {});
  assert.deepEqual(roundRangeParams({ from: 0, to: LAST_STOP }), {});
  assert.deepEqual(roundRangeParams({ from: 3, to: LAST_STOP }), { round_from: "series_b" });
  assert.deepEqual(roundRangeParams({ from: 0, to: 2 }), { round_to: "series_a" });
  assert.deepEqual(roundRangeParams({ from: 1, to: 3 }), { round_from: "seed", round_to: "series_b" });
  assert.deepEqual(roundRangeParams({ from: LAST_STOP, to: LAST_STOP }), { round_from: "series_d_plus" });
  assert.deepEqual(roundRangeParams({ from: 0, to: 0 }), { round_to: "pre_seed" });
  assert.deepEqual(roundRangeParams({ from: 4, to: 4 }), { round_from: "series_c", round_to: "series_c" });
});

test("roundRangeWords names all, one stop, later rounds and the two ends", () => {
  assert.equal(roundRangeWords(null), "All rounds");
  assert.equal(roundRangeWords({ from: 3, to: 3 }), "Series B only");
  assert.equal(roundRangeWords({ from: LAST_STOP, to: LAST_STOP }), "Series D or later");
  assert.equal(roundRangeWords({ from: 3, to: LAST_STOP }), "Series B or later");
  assert.equal(roundRangeWords({ from: 4, to: LAST_STOP }), "Series C or later");
  assert.equal(roundRangeWords({ from: 0, to: 2 }), "Up to Series A");
  assert.equal(roundRangeWords({ from: 0, to: 1 }), "Up to Seed");
  assert.equal(roundRangeWords({ from: 1, to: 3 }), "Seed to Series B");
  assert.equal(roundRangeWords({ from: 1, to: 2 }), "Seed to Series A");
  assert.equal(roundRangeWords({ from: 0, to: 0 }), "Pre-seed only");
  assert.equal(roundRangeWords({ from: 2, to: 2 }), "Series A only");
});

test("roundsOf lists the round types of the stops in order", () => {
  assert.deepEqual(roundsOf({ from: 0, to: 0 }), ["pre_seed"]);
  assert.deepEqual(roundsOf({ from: 1, to: 2 }), ["seed", "series_a"]);
  assert.deepEqual(roundsOf({ from: 2, to: 4 }), ["series_a", "series_b", "series_c"]);
  assert.deepEqual(roundsOf({ from: 3, to: LAST_STOP }), ["series_b", "series_c", "series_d_plus", "growth", "ipo"]);
  assert.deepEqual(roundsOf({ from: 0, to: LAST_STOP }), [
    "pre_seed", "seed", "series_a", "series_b", "series_c", "series_d_plus", "growth", "ipo",
  ]);
});
