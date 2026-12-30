import assert from "node:assert/strict";
import test from "node:test";
import { readAtMost } from "../lib/read-at-most";

const bytes = (text: string) => new TextEncoder().encode(text);
const decode = (value: ArrayBuffer | null) => value && new TextDecoder().decode(value);

test("readAtMost returns bodies below and exactly at the byte limit", async () => {
  assert.equal(decode(await readAtMost(new Response("lantern"), 8)), "lantern");
  assert.equal(decode(await readAtMost(new Response("mossglow"), 8)), "mossglow");

  const request = new Request("https://fablewick.example/upload", {
    method: "POST",
    body: "harbor",
  });
  assert.equal(decode(await readAtMost(request, 6)), "harbor");
});

test("readAtMost refuses a body above the limit while reading", async () => {
  assert.equal(await readAtMost(new Response("moonlit"), 6), null);

  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes("abc"));
      controller.enqueue(bytes("def"));
      controller.enqueue(bytes("g"));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await readAtMost(new Response(stream), 6), null);
  assert.equal(cancelled, true);
});

test("readAtMost refuses a stated length above the limit before reading", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes("ok"));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(body, { headers: { "content-length": "7" } });
  assert.equal(await readAtMost(response, 6), null);
  assert.equal(cancelled, true);
});

test("readAtMost counts bytes when a stated length is too small", async () => {
  const lied = new Response("0123456789", {
    headers: { "content-length": "2" },
  });
  assert.equal(await readAtMost(lied, 5), null);

  const fits = new Response("1234", { headers: { "content-length": "1" } });
  assert.equal(decode(await readAtMost(fits, 4)), "1234");
});

test("readAtMost treats a missing body as empty", async () => {
  const emptyRequest = await readAtMost(new Request("https://fablewick.example/"), 10);
  assert.ok(emptyRequest);
  assert.equal(emptyRequest.byteLength, 0);

  const emptyResponse = await readAtMost(new Response(null), 0);
  assert.ok(emptyResponse);
  assert.equal(emptyResponse.byteLength, 0);
});
