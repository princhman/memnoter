import test from "node:test";
import assert from "node:assert/strict";
import { homeActivity } from "../src/lib/home-activity.ts";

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
