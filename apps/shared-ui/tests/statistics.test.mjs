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
import * as Y from "yjs";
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

  // The last 365 days' heatmap, with the deleted card's review and not the future one:
  // seven days this year, both in December, 19 March 2025 and the five in June.
  const activity = region("Activity");
  await activity.getByRole("heading", { name: "15 active days" }).waitFor();
  await activity.getByText("20 reviews in the last year").waitFor();
  await activity.getByText("Today, 5 reviews").waitFor();
  // The page's period picker is the only one.
  assert.equal(await activity.getByLabel("Activity period").count(), 0);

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

test("the Review home opens Statistics and resumes today’s revealed card", async () => {
  const { page, errors, region, figures, rows } = await open("/review?module=B");
  const active = () => page.locator('[data-sidebar="menu-button"][data-active]').allTextContents();
  const header = page.locator("header.app-header");
  const start = header.getByRole("button", { name: "Review today’s cards", exact: true });
  await start.waitFor();
  assert.deepEqual(await header.locator("#page-actions-slot button").evaluateAll(buttons =>
    buttons.map(button => button.getAttribute("aria-label"))), ["Cards", "Review today’s cards"]);
  assert.match(await start.innerText(), /^Review today’s\s*\d/);
  const counts = start.locator("span[title]");
  assert.match(await counts.getAttribute("title"), /learn.*due.*new/);
  assert.equal(await start.getAttribute("aria-describedby"), await counts.getAttribute("id"));
  await page.keyboard.press("Space");
  const breadcrumb = page.getByRole("navigation", { name: "breadcrumb" });
  await breadcrumb.getByText("Today", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: /^Good/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Statistics", exact: true }).count(), 0);
  await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
  await page.getByRole("region", { name: "Activity" }).getByRole("button", { name: "Statistics", exact: true }).click();
  await page.waitForURL(/statistics\?module=B/);
  await region("Today").waitFor();
  assert.equal((await figures("Today")).Reviews, "0 | none yet");
  assert.equal((await figures("Today"))["Current streak"], "1 day");
  assert.deepEqual((await rows())[1], ["Last 7 days", "No reviews", "100% 1 / 1", "100% 1 / 1"]);
  assert.deepEqual(await figures("Card states"), { New: "1 | 50%", Learning: "0 | 0%", Young: "0 | 0%", Mature: "1 | 50%" });
  await region("Activity").getByRole("heading", { name: "1 active day" }).waitFor();
  assert.match((await active())[0], /^Review/);
  assert.equal((await active())[1], "B");

  // A Statistics filter has its own scope, independent of the Review home.
  await page.getByRole("button", { name: "Select statistics module" }).click();
  await page.getByRole("menuitemradio", { name: "A", exact: true }).click();
  await page.waitForURL(/module=A/);
  await region("Today").getByText("on 4 cards").waitFor();
  assert.equal((await figures("Card states")).Mature, "2 | 22%");
  await region("Future due").getByRole("button", { name: "90 days" }).click();
  await page.getByRole("button", { name: /^Back(?: to Review)?$/ }).click();
  await page.waitForURL(/review\?module=B$/);
  const resume = header.getByRole("button", { name: "Resume today’s review", exact: true });
  await resume.waitFor();
  assert.match(await resume.innerText(), /^Resume today’s\s*\d/);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: /^Good/ }).waitFor();

  // Keyboard navigation from the session uses the same home on the way back.
  await page.keyboard.press("Alt+s");
  await page.waitForURL(/statistics\?module=B/);
  await breadcrumb.getByText("Statistics", { exact: true }).waitFor();
  await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForURL(/review\?module=B$/);
  await page.getByRole("button", { name: "Resume today’s review" }).waitFor();

  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await page.waitForURL(/cards\?module=B/);
  await breadcrumb.getByText("Cards", { exact: true }).waitFor();
  await page.keyboard.press("Alt+s");
  await page.waitForURL(/statistics\?module=B/);
  await breadcrumb.getByRole("button", { name: "Review", exact: true }).click();
  await page.waitForURL(/review\?module=B$/);
  await page.getByRole("button", { name: "Resume today’s review" }).waitFor();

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

  await page.getByRole("button", { name: "Cards", exact: true }).click();
  await page.getByRole("grid", { name: "Flashcards" }).locator("[data-loaded=true]").first().click();
  await page.getByRole("group", { name: "Selection actions" }).getByRole("button", { name: "Study", exact: true }).click();
  await breadcrumb.getByText("Selected cards", { exact: true }).waitFor();
  await page.locator("header.app-header").getByText("1 left", { exact: true }).waitFor();
  await page.getByRole("button", { name: /^Back(?: to Review)?$/ }).click();
  await page.waitForURL(/review\?module=A$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("expanding modules restores their place and a section grades only its own cards", async () => {
  const moduleId = await call("create_module", { name: "Clinical review" });
  const note = new Y.Doc();
  const blocks = [
    ["heading", "Zebra findings", 1, "zebra"],
    ["heading", "Rhythms / ECG", 2, "rhythms"],
    ["paragraph", "Which tracing? :: ECG", 0, "ecg"],
    ["heading", "Earlier alphabetically", 1, "other"],
    ["paragraph", "Which tissue? :: Muscle", 0, "tissue"],
    ["heading", "No cards here", 1, "empty"],
  ].map(([type, text, level, id]) => {
    const node = new Y.XmlElement(type);
    const child = new Y.XmlText();
    child.insert(0, text);
    node.insert(0, [child]);
    if (level) {
      node.setAttribute("level", level);
      node.setAttribute("data-toc-id", id);
    } else node.setAttribute("cardId", id);
    return node;
  });
  note.getXmlFragment("default").insert(0, blocks);
  await call("save_compaction", { moduleId, newState: Array.from(Y.encodeStateAsUpdate(note)), updateId: 0 });
  note.destroy();
  const insert = db.prepare(`insert into cards(id,module_id,kind,front,back,section,due_at,created_at,updated_at)
    values (?,?,'basic',?,?,?,?,0,0)`);
  for (const [id, front, back, section] of [
    ["ecg", "Which tracing?", "ECG", ["Zebra findings", "Rhythms / ECG"]],
    ["tissue", "Which tissue?", "Muscle", ["Earlier alphabetically"]],
  ]) insert.run(id, moduleId, JSON.stringify([{ type: "text", text: front }]), JSON.stringify([{ type: "text", text: back }]), JSON.stringify(section), today(14));
  db.prepare("insert or replace into card_indexed_modules (module_id) values (?)").run(moduleId);

  const { page } = await open("/review");
  try {
    await page.setViewportSize({ width: 1280, height: 440 });
    const part = page.getByRole("region", { name: "Review one part" });
    const expand = part.getByRole("button", { name: "Show sections for Clinical review" });
    await expand.waitFor();
    assert.equal(await part.getByRole("button", { name: /^Rhythms/ }).count(), 0);
    await expand.click();
    // Subsections start folded under their section.
    const zebra = part.getByRole("button", { name: "Show sections in Zebra findings" });
    await zebra.waitFor();
    assert.equal(await part.getByRole("button", { name: /^Rhythms/ }).count(), 0);
    await zebra.click();
    const rhythm = part.getByRole("button", { name: /^Rhythms/ });
    await rhythm.waitFor();
    assert.deepEqual(
      (await part.getByRole("button").allTextContents()).filter(text => /Zebra|Rhythms|Earlier/.test(text))
        .map(text => text.match(/^[^0-9]+/)[0].trim()),
      ["Zebra findings", "Rhythms / ECG", "Earlier alphabetically"],
    );
    assert.equal(await part.getByText("No cards here", { exact: true }).count(), 0);
    await rhythm.scrollIntoViewIfNeeded();
    const scroll = await page.locator("main.app-scroll-container").evaluate(main => main.scrollTop);
    assert.ok(scroll > 0);
    await rhythm.click();
    await page.getByRole("navigation", { name: "breadcrumb" }).getByText("Rhythms / ECG", { exact: true }).waitFor();
    await page.getByText("Which tracing?", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByText("ECG", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Easy/ }).click();
    await page.getByText("You reviewed 1 card.", { exact: true }).waitFor();
    assert.deepEqual(db.prepare("select id, reps from cards where module_id=? order by id").all(moduleId)
      .map(({ id, reps }) => [id, reps]), [["ecg", 1], ["tissue", 0]]);
    await page.getByRole("button", { name: "Return to review" }).click();
    await part.getByRole("button", { name: "Hide sections for Clinical review", expanded: true }).waitFor();
    await page.waitForFunction(scroll => document.querySelector("main.app-scroll-container")?.scrollTop === scroll, scroll);
    await rhythm.getByText("Practice", { exact: true }).waitFor();
    await rhythm.click();
    await page.getByRole("navigation", { name: "breadcrumb" }).getByText("Practice Rhythms / ECG", { exact: true }).waitFor();
    await page.getByText("Which tracing?", { exact: true }).waitFor();

    await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
    await page.goto(url + "/" + moduleId);
    const empty = page.locator('.tiptap [data-toc-id="empty"]');
    const filter = page.getByRole("combobox", { name: "Filter insert commands" });
    await empty.click({ button: "right", timeout: 8000 });
    await filter.waitFor();
    assert.equal(await page.getByRole("option", { name: "Review section", exact: true }).count(), 0);
    await filter.press("Escape");
    await page.locator('.tiptap [data-toc-id="other"]').click({ button: "right" });
    await page.getByRole("option", { name: "Review section", exact: true }).click();
    const breadcrumb = page.getByRole("navigation", { name: "breadcrumb" });
    await breadcrumb.getByText("Earlier alphabetically", { exact: true }).waitFor();
    await page.getByText("Which tissue?", { exact: true }).waitFor();
    const reopen = async () => {
      await page.waitForURL(url + "/" + moduleId);
      await page.locator('.tiptap [data-toc-id="other"]').click({ button: "right" });
      await page.getByRole("option", { name: "Review section", exact: true }).click();
      await page.getByText("Which tissue?", { exact: true }).waitFor();
    };
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await reopen();
    await page.evaluate(() => window.dispatchEvent(new Event("memnoter:navigate-back")));
    await reopen();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("memnoter:navigation-swipe", {
      detail: { x: 700, y: 100, back: true, phase: "commit", progress: 1 },
    })));
    await reopen();
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: "Edit in note", exact: true }).click();
    const heading = page.locator('.tiptap [data-toc-id="other"]');
    await heading.click();
    await heading.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.insertText("Tissue basics");
    await heading.filter({ hasText: "Tissue basics" }).waitFor();
    await page.getByRole("button", { name: "Back to review", exact: true }).click();
    await breadcrumb.getByText("Tissue basics", { exact: true }).waitFor();
    await page.getByText("Which tissue?", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Good/ }).waitFor();

  } finally {
    await page.close();
    await call("delete_module", { moduleId });
  }
});

test("a learning card due later today opens the scheduled queue", async () => {
  const moduleId = await call("create_module", { name: "Waiting" });
  db.prepare("insert or replace into card_indexed_modules (module_id) values (?)").run(moduleId);
  db.prepare(`insert into cards(id,module_id,kind,front,back,section,due_at,state,created_at,updated_at)
    values ('waiting',?,'basic','[]','[]','["Waiting section"]',?,1,0,0)`).run(moduleId, today(15) + 30_000);
  const { page } = await open(`/review?module=${moduleId}`);
  try {
    const today = page.getByRole("button", { name: "Review today’s cards" });
    const section = page.getByRole("button", { name: /^Waiting section/ });
    await today.waitFor();
    await section.waitFor();
    assert.equal(await section.getByText("Practice", { exact: true }).count(), 0);
    const checkWait = async button => {
      await button.click();
      await page.getByRole("heading", { name: /^Next card in/ }).waitFor();
      assert(!new URL(page.url()).searchParams.has("cardStudy"));
      await page.getByRole("button", { name: "Return to review" }).click();
      await today.waitFor();
    };
    await checkWait(today);
    await checkWait(section);
  } finally {
    await page.close();
    await call("delete_module", { moduleId });
  }
});

test("a synced note reindex drops removed cards and keeps the unchanged answer revealed", async () => {
  const moduleId = await call("create_module", { name: "Synced note" });
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  for (const [id, content] of [["sync-first", "Keep this? :: Yes"], ["sync-second", "Remove this? :: Yes"]]) {
    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    paragraph.setAttribute("cardId", id);
    text.insert(0, content);
    paragraph.insert(0, [text]);
    fragment.insert(fragment.length, [paragraph]);
  }
  await call("save_compaction", { moduleId, newState: Array.from(Y.encodeStateAsUpdate(doc)), updateId: 0 });
  const face = text => JSON.stringify([{ type: "text", text }]);
  const insert = db.prepare("insert into cards(id,module_id,kind,front,back,due_at,created_at,updated_at) values (?,?,'basic',?,?,?,0,0)");
  insert.run("sync-first", moduleId, face("Keep this?"), face("Yes"), today(12));
  insert.run("sync-second", moduleId, face("Remove this?"), face("Yes"), today(13));
  db.prepare("insert or replace into card_indexed_modules(module_id) values (?)").run(moduleId);
  const { page } = await open(`/review?today=true&module=${moduleId}`);
  const remove = async index => {
    const state = Y.encodeStateVector(doc);
    fragment.delete(index, 1);
    const update = await call("add_update", { moduleId, bytes: Array.from(Y.encodeStateAsUpdate(doc, state)) });
    await page.evaluate(async args => {
      const { onRemote } = await import("/src/lib/sync/apply-remote.ts");
      onRemote({ updates: [args], deleted: [], modulesChanged: false, reviewsChanged: false, filesChanged: false });
    }, { moduleId, update });
  };
  try {
    const counts = page.locator("header.app-header");
    await counts.getByLabel(/2 new/).waitFor();
    await page.getByRole("button", { name: "Show answer" }).click();
    await remove(1);
    await counts.getByLabel(/1 new/).waitFor();
    await page.getByText("Keep this?", { exact: true }).waitFor();
    await page.getByRole("button", { name: /^Good/ }).waitFor();
    await remove(0);
    await page.getByRole("heading", { name: "All caught up" }).waitFor();
  } finally {
    await page.close();
    doc.destroy();
    await call("delete_module", { moduleId });
  }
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
