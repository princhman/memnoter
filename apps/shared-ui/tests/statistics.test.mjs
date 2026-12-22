// The Statistics page on the real app entry, over the real core. The rows below
// are the fixture of crates/memnoter-core/src/statistics/tests.rs, and every
// expected number on screen is worked out from them by hand.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { browserHarness } from "./support/browser.mjs";
import { intervalSummary, reviewBins } from "../src/lib/statistics.ts";

const { createServer, webkit } = browserHarness(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
const workspace = fileURLToPath(new URL("../../..", import.meta.url));
const at = (year, month, day, hour = 0, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();
const today = (hour, minute = 0) => at(2026, 3, 18, hour, minute);

test("a long history is drawn by week or month, with every review counted once", () => {
  const day = (day, young) => ({ day, learning: 1, young, mature: 0, timeMs: 1000, timed: 1 });
  const days = [day("2024-01-10", 2), day("2026-03-02", 3), day("2026-03-18", 4)];
  const year = reviewBins(days, "2026-03-18", 365);
  assert.equal(year.unit, "week");
  // Monday 16 March to today.
  assert.deepEqual([year.bins.at(-1).key, year.bins.at(-1).days, year.bins.at(-1).young], ["2026-03-16", 3, 4]);
  assert.deepEqual(year.total, { reviews: 9, studied: 2, timeMs: 2000, timed: 2, timedDays: 2, days: 365 });
  const all = reviewBins(days, "2026-03-18", null);
  assert.equal(all.unit, "month");
  assert.equal(all.bins[0].key, "2024-01-01");
  assert.equal(all.total.reviews, 12);
  assert.equal(all.total.days, 799);
  // A new history still fills a month, but is averaged over its own days.
  const young = reviewBins([day("2026-03-17", 1)], "2026-03-18", null);
  assert.deepEqual([young.unit, young.bins.length, young.total.days], ["day", 30, 2]);
});

test("interval columns have equal widths and the median is the middle card", () => {
  const summary = intervalSummary([[1, 3], [10, 1], [100, 2]]);
  assert.equal(summary.median, 5.5);
  assert.equal(summary.average, 35.5);
  assert.deepEqual(summary.bins.map(bin => bin.to - bin.from), Array(15).fill(6));
  assert.equal(summary.bins.reduce((sum, bin) => sum + bin.cards, 0), 6);
});

let server, browser, url, child, call, db;

before(async () => {
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  child = spawn(join(workspace, "target/debug/examples/command-harness"), [], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = [];
  createInterface({ input: child.stdout }).on("line", line => pending.shift()(JSON.parse(line)));
  call = async (command, args = {}) => {
    const response = await new Promise(resolve => {
      pending.push(resolve);
      child.stdin.write(JSON.stringify({ command, args }) + "\n");
    });
    if (response.error) throw new Error(response.error.message ?? response.error);
    return response.value;
  };
  await call("modules");
  db = new DatabaseSync(join(tmpdir(), `memnoter-harness-${child.pid}`, "main.db"));
  seed(db);

  server = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
  url = `http://localhost:${server.httpServer.address().port}`;
});

after(async () => {
  await browser?.close();
  await server?.close();
  db?.close();
  if (child) {
    const exit = once(child, "exit");
    child.stdin.end();
    await exit;
  }
});

function seed(db) {
  for (const id of ["A", "B"]) {
    db.prepare("insert into modules (id, name) values (?, ?)").run(id, id);
    // Their notes are empty; indexing them again would delete the cards.
    db.prepare("insert into card_indexed_modules (module_id) values (?)").run(id);
  }
  const card = db.prepare(`insert into cards (id, module_id, kind, front, back, due_at, state, scheduled_days,
    difficulty, stability, created_at, updated_at, deleted_at) values (?, ?, 'basic', '[]', '[]', ?, ?, ?, ?, ?, 0, 0, ?)`);
  for (const [id, module, state, due, interval, difficulty, deleted = null] of [
    ["n1", "A", 0, today(0), 0, 0], ["n2", "A", 0, today(0), 0, 0], ["b2", "B", 0, today(0), 0, 0],
    ["l1", "A", 1, today(16), 0.007, 6], ["r1", "A", 3, at(2026, 3, 17, 10), 1, 9.5],
    ["y1", "A", 2, today(8), 5, 1], ["y2", "A", 2, at(2026, 3, 19, 9), 20.9, 5.5],
    ["o1", "A", 2, at(2026, 3, 8, 9), 10, 4], ["m1", "A", 2, at(2026, 4, 16, 9), 21, 10],
    ["m2", "A", 2, at(2026, 4, 17, 9), 100.4, 3], ["b1", "B", 2, at(2026, 3, 19, 9), 40, 7],
    ["d1", "A", 2, at(2026, 3, 19, 9), 2, 8, 1],
  ]) card.run(id, module, due, state, interval, difficulty, state ? 1 : 0, deleted);
  const log = db.prepare(`insert into review_log (card_id, review_time, state, scheduled_days, rating, duration_ms,
    fsrs_model, schedule_status, due_at, stability, stability_fast, difficulty, learning_step)
    values (?, ?, ?, ?, ?, ?, 'fsrs-7', 'review', 0, 1, 1, 5, 0)`);
  for (const row of [
    ["y1", today(9), 2, 5, 3, 5000], ["m1", today(9, 5), 2, 21, 1, 90000], ["m1", today(9, 10), 3, 1, 3, 4000],
    ["m2", today(9, 20), 2, 100.4, 4, null], ["n1", today(10), 0, 0, 2, 8000],
    ["y1", at(2026, 3, 19), 2, 5, 3, 1000],
    ["y2", at(2026, 3, 17, 23, 59), 2, 20.9, 1, 6000], ["b1", at(2026, 3, 17, 12), 2, 40, 3, 10000],
    ["d1", at(2026, 3, 16, 10), 2, 2, 2, 3000], ["o1", at(2026, 3, 12, 14), 2, 3, 3, 2000],
    ["o1", at(2026, 3, 11, 14), 2, 2, 1, 2000], ["m2", at(2026, 2, 17, 14), 2, 50, 3, 1000],
    ["m2", at(2026, 2, 16, 14), 2, 30, 1, 1000],
    ["y1", at(2025, 12, 19, 8), 1, 0.007, 3, null], ["y1", at(2025, 12, 18, 8), 0, 0, 3, null],
    ["y1", at(2025, 3, 19, 8), 2, 1, 3, null], ["y1", at(2025, 3, 18, 8), 2, 1, 1, null],
    ...[1, 2, 3, 4, 5].map(day => ["n2", at(2025, 6, day, 20), 1, 0.007, 3, null]),
  ]) log.run(...row);
}

async function open(route) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(today(15)));
  await page.exposeFunction("rustCall", (command, args) =>
    command.startsWith("plugin:") || command === "set_editor_history" ? 1 : call(command, args));
  await page.addInitScript(() => {
    window.installTestBridge({ tauri: { invoke: (command, args) => window.rustCall(command, args) } });
  });
  await page.goto(url + route);
  const region = name => page.getByRole("region", { name, exact: true });
  // Each figure of a section as "value" or "value | detail".
  const figures = name => region(name).locator("dl > div").evaluateAll(items => Object.fromEntries(items.map(item =>
    [item.querySelector("dt").textContent, [...item.querySelector("dd").children].map(part => part.textContent).join(" | ")])));
  const rows = () => region("True retention").locator("tbody tr").evaluateAll(rows => rows.map(row =>
    [...row.children].map(cell => [...cell.querySelectorAll("span")].map(part => part.textContent).join(" ") || cell.textContent)));
  const buttons = () => region("Answer buttons").locator("li > span").allTextContents();
  return { page, errors, region, figures, rows, buttons };
}

test("every number matches the fixture", async () => {
  const { page, errors, region, figures, rows, buttons } = await open("/statistics");
  await region("Today").waitFor();
  assert.deepEqual(await figures("Today"), {
    Reviews: "5 | on 4 cards", Time: "1.3 min | 19.3 s per answer", Correct: "80% | mature 1 of 2",
    "Current streak": "3 days", "Longest streak": "5 days",
  });
  assert.deepEqual(await figures("Future due"), { Overdue: "2", "Next 30 days": "5", "Per day": "0.2", "Daily load": "2.4" });
  assert.deepEqual(await rows(), [
    ["Today", "100% 1 / 1", "50% 1 / 2", "66.7% 2 / 3"],
    ["Last 7 days", "75% 3 / 4", "66.7% 2 / 3", "71.4% 5 / 7"],
    ["Last 30 days", "60% 3 / 5", "75% 3 / 4", "66.7% 6 / 9"],
  ]);
  assert.match(await region("True retention").innerText(), /23\.3 points under target/);
  assert.deepEqual(await figures("Reviews"),
    { Total: "11", "Days studied": "20% | 6 of 30 days", "Per day studied": "1.8", "Per day": "0.4" });
  assert.deepEqual(await figures("Time"),
    { Total: "1.7 min", "Per day studied": "16.8 s", "Per answer": "10.1 s", "Without time": "1 | answers left out" });
  assert.deepEqual(await buttons(), [
    "Again: 0 answers, 0%", "Hard: 1 answer, 50%", "Good: 1 answer, 50%", "Easy: 0 answers, 0%",
    "Again: 2 answers, 40%", "Hard: 1 answer, 20%", "Good: 2 answers, 40%", "Easy: 0 answers, 0%",
    "Again: 1 answer, 25%", "Hard: 0 answers, 0%", "Good: 2 answers, 50%", "Easy: 1 answer, 25%",
  ]);
  assert.deepEqual(await figures("Card states"), { New: "3 | 27%", Learning: "2 | 18%", Young: "3 | 27%", Mature: "3 | 27%" });
  assert.deepEqual(await figures("Intervals"), { Median: "20.5 days", Longest: "3.3 months | average 1.1 months" });
  assert.deepEqual(await figures("Difficulty"), { Median: "53% | 8 cards" });
  await region("Hour of day").getByRole("button", { name: /^9:00.AM to 10:00.AM: 4 reviews, 75% correct$/ }).first().waitFor();

  // The year's heatmap, with the deleted card's review and not the future one.
  const activity = region("Activity");
  await activity.getByRole("heading", { name: "7 active days" }).waitFor();
  await activity.getByText("12 reviews in 2026").waitFor();
  await activity.getByText("Today, 5 reviews").waitFor();
  await activity.getByLabel("Activity period").selectOption("2025");
  // Both days in December, both in March and the five in June.
  await activity.getByRole("heading", { name: "9 active days" }).waitFor();
  await activity.getByLabel("Activity period").selectOption("2026");

  // Arrows move along the bars, and the focused one is named below.
  const due = region("Future due");
  await due.getByRole("button", { name: "Today: 2 cards due" }).focus();
  await page.keyboard.press("ArrowRight");
  await due.getByText("Thu, Mar 19: 2 cards due").waitFor();
  await due.getByRole("button", { name: "90 days" }).click();
  assert.deepEqual(await figures("Future due"), { Overdue: "2", "Next 90 days": "6", "Per day": "0.1", "Daily load": "2.4" });

  await page.getByRole("button", { name: "Statistics period: 1 month" }).click();
  await page.getByRole("menuitemradio", { name: "All time" }).click();
  await page.waitForURL(/period=all/);
  assert.deepEqual((await rows()).at(-1), ["All time", "57.1% 4 / 7", "60% 3 / 5", "58.3% 7 / 12"]);
  assert.equal((await figures("Reviews")).Total, "21");
  assert.deepEqual(errors, []);
  await page.close();
});

test("Review's header opens it, and going back resumes the same review", async () => {
  const { page, errors, region, figures, rows } = await open("/review?module=B");
  const active = () => page.locator('[data-sidebar="menu-button"][data-active]').allTextContents();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: /^Good/ }).waitFor();
  await page.getByRole("button", { name: "Statistics", exact: true }).click();
  await page.waitForURL(/statistics\?module=B/);
  await region("Today").waitFor();
  assert.equal((await figures("Today")).Reviews, "0 | none yet");
  assert.equal((await figures("Today"))["Current streak"], "1 day");
  assert.deepEqual((await rows())[1], ["Last 7 days", "No reviews", "100% 1 / 1", "100% 1 / 1"]);
  assert.deepEqual(await figures("Card states"), { New: "1 | 50%", Learning: "0 | 0%", Young: "0 | 0%", Mature: "1 | 50%" });
  await region("Activity").getByRole("heading", { name: "1 active day" }).waitFor();
  assert.match((await active())[0], /^Review/);
  assert.equal((await active())[1], "B");

  // Changing what is shown keeps the way back: the answer is still revealed.
  await page.getByRole("button", { name: "Select statistics module" }).click();
  await page.getByRole("menuitemradio", { name: "A", exact: true }).click();
  await page.waitForURL(/module=A/);
  await region("Today").getByText("on 4 cards").waitFor();
  assert.equal((await figures("Card states")).Mature, "2 | 22%");
  await region("Future due").getByRole("button", { name: "90 days" }).click();
  const backLabel = process.platform === "darwin" ? "Back" : "Back to Review";
  await page.getByRole("button", { name: backLabel, exact: true }).click();
  await page.waitForURL(/review\?module=B$/);
  await page.getByRole("button", { name: /^Good/ }).waitFor();

  // Alt-S is the same door, and the breadcrumb names where it leads back to.
  await page.keyboard.press("Alt+s");
  await page.waitForURL(/statistics\?module=B/);
  await page.getByRole("navigation", { name: "breadcrumb" }).getByText("Statistics", { exact: true }).waitFor();
  await page.getByRole("navigation", { name: "breadcrumb" }).getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForURL(/review\?module=B$/);
  await page.getByRole("button", { name: /^Good/ }).waitFor();

  // Statistics in Cards still belongs to the review that opened the table.
  await page.locator("header.app-header").getByRole("button", { name: "Cards", exact: true }).click();
  await page.waitForURL(/cards\?module=B/);
  await page.locator("header.app-header").getByRole("button", { name: "Statistics", exact: true }).click();
  await page.waitForURL(/statistics\?module=B/);
  await page.getByRole("navigation", { name: "breadcrumb" }).getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForURL(/review\?module=B$/);
  await page.getByRole("button", { name: /^Good/ }).waitFor();

  // For all modules Review stays the sidebar's entry, and a day narrows the page.
  await page.goto(url + "/review");
  await page.getByRole("button", { name: "Statistics", exact: true }).click();
  await page.waitForURL(current => current.pathname === "/statistics" && !current.search.includes("module="));
  await region("Today").waitFor();
  assert.match((await active()).join(), /^Review/);
  await region("Activity").getByRole("button", { name: "Mar 17, 2 reviews" }).click();
  await region("Activity").getByRole("button", { name: "B 1 review" }).click();
  await page.waitForURL(/module=B/);

  // The command palette reaches it from another section, with that scope.
  await page.goto(url + "/cards?module=A");
  await page.getByRole("button", { name: "Select module section" }).waitFor();
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.press(`${mod}+k`);
  await page.getByRole("combobox", { name: "Search modules and commands" }).fill("statistics");
  await page.keyboard.press("Enter");
  await page.waitForURL(/statistics\?module=A/);
  await region("Today").waitFor();
  await page.getByRole("navigation", { name: "breadcrumb" }).getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForURL(/review\?module=A$/);
  assert.deepEqual(errors, []);
  await page.close();
});

// Last: it changes the collection the tests above read.
test("it follows the study day, retention targets and suspended cards", async () => {
  await call("set_study_options", { moduleId: null, patch: { dayStartHour: 10, desiredRetention: 0.8 } });
  await call("set_study_options", { moduleId: "A", patch: { desiredRetention: 0.95 } });
  await call("set_card_state", { cardIds: ["o1"], edits: [{ field: "suspended", value: true }] });
  const { page, errors, region, figures, rows } = await open("/statistics");
  await region("Today").waitFor();
  // The day began at 10:00, so this morning's earlier answers were yesterday's.
  assert.equal((await figures("Today")).Reviews, "2 | on 2 cards");
  assert.deepEqual((await rows())[1], ["Last 7 days", "80% 4 / 5", "66.7% 2 / 3", "75% 6 / 8"]);
  await region("True retention").getByText("Default target 80%").waitFor();
  await region("Activity").getByText("Today, 2 reviews").waitFor();
  // o1 is suspended; y1, due at 08:00, was due in the study day now over.
  assert.deepEqual(await figures("Future due"), { Overdue: "2", "Next 30 days": "5", "Per day": "0.2", "Daily load": "2.3" });
  assert.deepEqual(await figures("Card states"),
    { New: "3 | 27%", Learning: "2 | 18%", Young: "2 | 18%", Mature: "3 | 27%", Suspended: "1 | 9%" });

  await page.getByRole("button", { name: "Select statistics module" }).click();
  await page.getByRole("menuitemradio", { name: "A", exact: true }).click();
  await region("True retention").getByText("Target 95%", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
});
