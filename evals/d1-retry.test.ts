import assert from "node:assert/strict";
import test from "node:test";
import { isTransientDatabaseError, retryWhenOverloaded } from "../lib/d1-retry";

test("D1 overload errors are tried again, other errors are not", async () => {
  assert.ok(isTransientDatabaseError(new Error("D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window")));
  assert.ok(!isTransientDatabaseError(new Error("no such column: jobs.x")));

  let calls = 0;
  const value = await retryWhenOverloaded(async () => {
    calls += 1;
    if (calls < 3) throw new Error("D1 DB is overloaded");
    return "ok";
  }, [0, 0, 0]);
  assert.equal(value, "ok");
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(retryWhenOverloaded(async () => {
    calls += 1;
    throw new Error("no such table: x");
  }, [0, 0, 0]), /no such table/);
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(retryWhenOverloaded(async () => {
    calls += 1;
    throw new Error("D1 DB is overloaded");
  }, [0, 0]), /overloaded/);
  assert.equal(calls, 3);
});

test("the job export says when it is cut short", async () => {
  const { readFile } = await import("node:fs/promises");
  const route = await readFile("app/exports/jobs.jsonl/route.ts", "utf8");
  assert.match(route, /"X-Total-Count"/);
  assert.match(route, /export_incomplete/);
});
