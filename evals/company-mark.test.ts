import assert from "node:assert/strict";
import test from "node:test";
import { MARK_TONES, markLetters, markPattern, markTone } from "../lib/home/company-mark";

test("markLetters drops legal endings, takes two initials or one, and keeps leading digits", () => {
  assert.equal(markLetters("Better Meat Co."), "BM");
  assert.equal(markLetters("Super Dispatch"), "SD");
  assert.equal(markLetters("Firmatek"), "F");
  assert.equal(markLetters("701x"), "701");
  assert.equal(markLetters("!!!"), "?");
  assert.equal(markLetters("Acme Inc."), "A");
  assert.equal(markLetters("Acme LLC"), "A");
  assert.equal(markLetters("Acme Corp"), "A");
  assert.equal(markLetters("Acme Ltd"), "A");
  assert.equal(markLetters("Acme Co."), "A");
  assert.equal(markLetters("Ångström"), "Å");
  assert.equal(markLetters("Élan"), "É");
  assert.equal(markLetters("日本 Labs"), "日L");
});

test("the same name gives the same pattern twice, in an 8 by 5 grid of 0, 1 and 2", () => {
  const names = ["Northwind Labs", "Contoso", "701x", ""];
  for (const name of names) {
    const first = markPattern(name);
    const second = markPattern(name);
    assert.deepEqual(first, second);
    assert.equal(first.length, 5);
    for (const row of first) {
      assert.equal(row.length, 8);
      for (const cell of row) assert.ok(cell === 0 || cell === 1 || cell === 2);
    }
  }
});

test("200 invented names fill about one third of the grid and use all four tones", () => {
  const prefixes = ["Alder", "Birch", "Cedar", "Dune", "Elm", "Fern", "Grove", "Harbor", "Ivy", "Juniper"];
  const suffixes = ["Labs", "Works", "Systems", "Studio", "Foods", "Health", "Cloud", "Robotics", "Supply", "Energy"];
  const names = Array.from({ length: 200 }, (_, index) => `${prefixes[index % prefixes.length]} ${suffixes[Math.floor(index / prefixes.length) % suffixes.length]} ${index + 1}`);
  let filled = 0;
  const tones = new Set<string>();
  for (const name of names) {
    const pattern = markPattern(name);
    const cells = pattern.flat();
    const count = cells.filter((cell) => cell !== 0).length;
    filled += count;
    assert.ok(count / cells.length >= 0.2 && count / cells.length <= 0.45, `${name} is ${count} of ${cells.length} filled`);
    for (const cell of cells) assert.ok(cell === 0 || cell === 1 || cell === 2);
    tones.add(markTone(name));
  }
  const ratio = filled / (names.length * 40);
  assert.ok(ratio >= 0.2 && ratio <= 0.45, `${ratio} filled`);
  assert.deepEqual([...tones].sort(), [...MARK_TONES].sort());
});

test("an empty name does not fail", () => {
  assert.equal(markLetters(""), "?");
  assert.doesNotThrow(() => markPattern(""));
  assert.doesNotThrow(() => markTone(""));
  assert.ok(MARK_TONES.includes(markTone("")));
});
