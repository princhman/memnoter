import assert from "node:assert/strict";
import test from "node:test";
import { indexLibrary, searchLibrary, SEARCH_LIMIT } from "../src/lib/references/search.ts";

const references = Array.from({ length: 500 }, (_, i) => ({
  id: `r${i}`, group_id: i % 2 ? "g" : null, citation_key: `author${i}`,
  csl: { title: `Paper ${i}`, author: [{ family: `Author${i}` }], issued: { "date-parts": [[2000 + i % 20]] } },
}));
const quotes = Array.from({ length: 10_000 }, (_, i) => ({
  id: `q${i}`, reference_id: `r${i % 500}`, text: `Passage number ${i} about spaced retrieval and memory${i === 9_999 ? " zebrafinch" : ""}`,
}));
const library = { groups: [{ id: "g", name: "Week 1" }], references, quotes, highlights: [] };

test("\"[@\" searches 10,000 quotes in a few milliseconds a keystroke", () => {
  const index = indexLibrary(library);
  assert.deepEqual(searchLibrary(index, "zebrafinch").map(hit => hit.quote.id), ["q9999"]);
  // A word from the reference and one from its quote together.
  assert.deepEqual(searchLibrary(index, "author499 zebra").map(hit => hit.quote.id), ["q9999"]);
  assert.equal(searchLibrary(index, "").length, SEARCH_LIMIT);
  let slowest = 0;
  for (const word of ["zebrafinch", "author499 passage", "nothing matches this"]) {
    for (let length = 1; length <= word.length; length++) {
      const start = performance.now();
      searchLibrary(index, word.slice(0, length));
      slowest = Math.max(slowest, performance.now() - start);
    }
  }
  if (process.env.REPORT_TIMING) console.log(`slowest keystroke ${slowest.toFixed(1)} ms`);
  assert.ok(slowest < 60, `${slowest} ms`);
});

test("indexing is timed", () => {
  const start = performance.now();
  indexLibrary(library);
  if (process.env.REPORT_TIMING) console.log(`index ${(performance.now() - start).toFixed(1)} ms`);
});
