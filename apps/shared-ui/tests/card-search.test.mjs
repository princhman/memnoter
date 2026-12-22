import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCardSearch } from "../src/lib/card-search.ts";
import { cardDueTimes, parseCardDueDate } from "../src/lib/card-due-date.ts";

test("card search intersects an Anki-style query with words and quoted phrases", () => {
  const query = String.raw`water "ion \"pump\"" -reverse deck:"Cell Biology" tag:Biology::Cell flag:1 prop:lapses>3 prop:ivl>=10 -prop:due<=1`;
  assert.deepEqual(parseCardSearch(query), {
    invalid: undefined,
    terms: [
      { kind: "text", value: "water" },
      { kind: "text", value: 'ion "pump"' },
      { kind: "text", value: "reverse", negate: true },
      { kind: "module", value: "Cell Biology" },
      { kind: "tag", value: "Biology::Cell" },
      { kind: "flag", value: 1 },
      { kind: "property", property: "lapses", comparison: "gt", value: 3 },
      { kind: "property", property: "interval", comparison: "ge", value: 10 },
      { kind: "property", property: "due", comparison: "le", value: 1, negate: true },
    ],
  });
});

test("every supported state and each comparison maps to its core predicate", () => {
  assert.deepEqual(parseCardSearch("is:suspended is:NEW is:due is:learn is:review is:buried is:leech").terms.map(term => term.value),
    ["suspended", "new", "due", "learning", "review", "buried", "leech"]);
  assert.deepEqual(parseCardSearch("prop:due<0 prop:due=-2 prop:due!=0").terms, [
    { kind: "property", property: "due", comparison: "lt", value: 0 },
    { kind: "property", property: "due", comparison: "eq", value: -2 },
    { kind: "property", property: "due", comparison: "ne", value: 0 },
  ]);
});

test("a mistyped term reports a hint and keeps the valid part of the query", () => {
  assert.deepEqual(parseCardSearch('is:missing "pH: buffer" flag:9 deck:"Cell Biology'), {
    invalid: "is:missing",
    terms: [{ kind: "text", value: "pH: buffer" }],
  });
  assert.equal(parseCardSearch('deck:"Cell').invalid, 'deck:"Cell');
  assert.equal(parseCardSearch("prop:ivl>=-1").terms.length, 0);
  assert.equal(parseCardSearch("is:constructor").terms.length, 0);
});

test("the due date form validates real dates and inclusive day ranges", () => {
  const day = { label: "2026-12-21", start: new Date(2026, 11, 21, 4).getTime(), hour: 4 };
  assert.deepEqual(cardDueTimes(parseCardDueDate("0"), day), [day.start]);
  assert.deepEqual(cardDueTimes(parseCardDueDate("3 - 5"), day), [24, 25, 26].map(date => new Date(2026, 11, date, 4).getTime()));
  assert.deepEqual(cardDueTimes(parseCardDueDate("2026-12-25"), day), [new Date(2026, 11, 25, 4).getTime()]);
  for (const invalid of ["5-3", "10000000000", "2026-02-29", "0.5", "2026-13-02"]) assert.equal(parseCardDueDate(invalid), undefined);
});
