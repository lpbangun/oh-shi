import assert from "node:assert/strict";
import test from "node:test";
import { postingStart } from "../lib/posting-start";

test("an agent sees the first words of a posting without tags, cut at a word", () => {
  assert.equal(postingStart("&lt;p&gt;&lt;strong&gt;About Acme&lt;/strong&gt;&lt;/p&gt; &lt;p&gt;We sell R&amp;amp;D tools."), "About Acme We sell R&D tools.");
  const long = postingStart("Acme builds satellites. ".repeat(400))!;
  assert.ok(long.length <= 201 && /\w+\.?…$/.test(long));
  assert.equal(postingStart("Canonical posting for Engineer."), null);
  assert.equal(postingStart(null), null);
  const cut = postingStart(`<p>Acme</p><img alt="${"x".repeat(4000)}">`);
  assert.equal(cut, "Acme");
});
