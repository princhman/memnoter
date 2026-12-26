import test from "node:test";
import assert from "node:assert/strict";
import { homeActivity, shadeScale } from "../src/lib/home-activity.ts";

test("calendar keeps earlier years and filters future reviews and other modules", () => {
  const row = { moduleId: "a", day: "2026-01-12", reviews: 1 };
  const earlier = { ...row, day: "2024-02-29" };
  const rows = [row, earlier, { ...row, moduleId: "b" }, { ...row, day: "2026-01-13" }];
  const today = new Date(2026, 0, 12);
  const days = homeActivity(rows, today, "a");
  assert.equal(days.size, 2);
  assert.deepEqual(days.get(row.day), [row]);
  assert.deepEqual(days.get(earlier.day), [earlier]);
  assert.equal(homeActivity(rows, today).get(row.day).length, 2);
});

test("calendar shades follow the user's own volume, whatever one huge day did", () => {
  const heavy = shadeScale([0, 40, 80, 120, 150, 160, 180, 200, 200, 210, 4000]);
  assert.deepEqual([0, 40, 90, 140, 210, 4000].map(heavy), [0, 1, 2, 3, 4, 4]);
  // A light user still sees steps, and one review is not a heavy day.
  assert.deepEqual([1, 2, 3, 4].map(shadeScale([1, 2, 3, 4])), [1, 2, 3, 4]);
  assert.equal(shadeScale([1])(1), 1);
  assert.equal(shadeScale([])(0), 0);
});
