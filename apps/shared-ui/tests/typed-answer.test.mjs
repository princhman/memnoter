import assert from "node:assert/strict";
import { test } from "node:test";
import { compareAnswer, expectedAnswer } from "../src/lib/typed-answer.ts";

const text = value => ({ type: "text", text: value });

test("a typed answer is compared ignoring case and outer spaces", () => {
  assert.equal(compareAnswer("  atp SYNTHASE ", "ATP synthase").correct, true);
  // The same accent, composed by one keyboard and combined by another.
  assert.equal(compareAnswer("café", "café").correct, true);
  const result = compareAnswer("mitocondria!", "mitochondria");
  assert.equal(result.correct, false);
  assert.deepEqual(result.typed, [{ text: "mitocondria", match: true }, { text: "!", match: false }]);
  assert.deepEqual(result.expected, [{ text: "mitoc", match: true }, { text: "h", match: false }, { text: "ondria", match: true }]);
});

test("a card expects its answer text, only the asked clozes, and nothing it cannot type", () => {
  assert.equal(expectedAnswer("basic", [text("two\n  words")]), "two words");
  assert.equal(expectedAnswer("cloze", [
    text("The "), { type: "cloze", children: [text("heart")] }, text(" has "), { type: "hidden", children: [text("four")] },
    { type: "block", children: [{ type: "cloze", children: [text("valves")] }] },
  ]), "heart, valves");
  assert.equal(expectedAnswer("cloze", [{ type: "cloze", children: [{ type: "math", tex: "x^2" }] }]), null);
  assert.equal(expectedAnswer("basic", [{ type: "image", fileId: "f", alt: "" }]), null);
  assert.equal(expectedAnswer("list", [text("first")]), null);
});

test("an overlong answer shows the excess as a mismatch", () => {
  const expected = "a".repeat(500);
  assert.equal(compareAnswer(` ${expected.toUpperCase()} `, expected).correct, true);
  const extra = " extra🙂" + "x".repeat(10_000);
  const result = compareAnswer(expected + extra, expected);
  assert.equal(result.correct, false);
  assert.deepEqual(result.typed, [{ text: expected, match: true }, { text: extra, match: false }]);
  assert.deepEqual(result.expected, [{ text: expected, match: true }]);
});
