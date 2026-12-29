import assert from "node:assert/strict";
import { before, test } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { browserHarness } from "./support/browser.mjs";

const { createServer, webkit } = browserHarness(import.meta.url);
const workspace = fileURLToPath(new URL("../../..", import.meta.url));
const root = fileURLToPath(new URL("..", import.meta.url));
const mod = process.platform === "darwin" ? "Meta" : "Control";
let browser, url;

before(async () => {
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  const server = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: "error" });
  await server.listen();
  url = `http://localhost:${server.httpServer.address().port}`;
  browser = await webkit.launch();
});

async function withTable(run, { timezoneId, now, count = 180, width = 1100, ankiSession } = {}) {
  const child = spawn(`${workspace}/target/debug/examples/command-harness`, [], {
    stdio: ["pipe", "pipe", "inherit"],
    env: timezoneId ? { ...process.env, TZ: timezoneId } : process.env,
  });
  const exit = once(child, "exit");
  const pending = [];
  createInterface({ input: child.stdout }).on("line", line => pending.shift()(line));
  const calls = [];
  const call = async (command, args = {}) => {
    const start = performance.now();
    const line = await new Promise(resolve => {
      pending.push(resolve);
      child.stdin.write(JSON.stringify({ command, args }) + "\n");
    });
    calls.push({ command, bytes: Buffer.byteLength(line), ms: performance.now() - start });
    const response = JSON.parse(line);
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    return response.value;
  };
  const page = await browser.newPage({ viewport: { width, height: 740 }, locale: "en-US", timezoneId });
  if (now) await page.clock.setFixedTime(now);
  try {
    const doc = new Y.Doc();
    const cards = [];
    const paragraphs = [];
    for (let index = 0; index < count; index++) {
      const id = `orbit-${String(index).padStart(3, "0")}`;
      const front = `Orbit ${index} question`;
      const back = index % 12 === 0 ? "Moon only" : "Satellites are in orbit";
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.setAttribute("cardId", id);
      const text = new Y.XmlText();
      text.insert(0, `${front} :: ${back}`);
      paragraph.insert(0, [text]);
      paragraphs.push(paragraph);
      cards.push({ id, kind: "basic", front: [{ type: "text", text: front }], back: [{ type: "text", text: back }] });
    }
    doc.getXmlFragment("default").insert(0, paragraphs);
    const moduleId = await call("import_module", { name: "Astronomy", bytes: Array.from(Y.encodeStateAsUpdate(doc)), images: [] });
    doc.destroy();
    await call("sync_cards", { moduleId, cards });
    await page.exposeFunction("rustCall", (command, args) => {
      if (command === "pick_anki_package") return ankiSession;
      if (command === "close_anki_package") return null;
      if (command.startsWith("plugin:") || command === "set_editor_history") return 1;
      if (command === "local_backup_settings") return { enabled: false, folder: null, warnings: [] };
      return call(command, args);
    });
    await page.addInitScript(() => {
      window.installTestBridge({ tauri: { invoke: (command, args) => window.rustCall(command, args) } });
    });
    await page.goto(url);
    await page.getByRole("button", { name: "Cards", exact: true }).click();
    const grid = page.getByRole("grid", { name: "Flashcards" });
    const search = page.getByRole("textbox", { name: "Search cards" });
    await grid.locator("[data-loaded=true]").first().waitFor();
    await run({ call, calls, page, moduleId, grid, search, cards });
  } finally {
    await page.close();
    child.stdin.end();
    await exit;
  }
}

test("select all reaches every matching card beyond the DOM window and bulk flags can be undone", () =>
  withTable(async ({ call, grid, page, search }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await search.fill('"Satellites are in orbit" -moon');
    await page.getByText("165 cards", { exact: true }).waitFor();
    assert.ok(await grid.locator("[data-card-row]").count() < 40);
    await grid.locator("[data-loaded=true]").first().click();
    await page.keyboard.press(`${mod}+a`);
    await page.getByText("165 selected", { exact: true }).waitFor();

    const actions = page.getByRole("group", { name: "Selection actions" });
    await actions.getByRole("button", { name: "Flag", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Red", exact: true }).click();
    const toaster = page.locator('[data-sonner-toaster][data-x-position="right"][data-y-position="bottom"]');
    const toast = toaster.locator('[data-sonner-toast][data-mounted="true"]').filter({ hasText: "Flagged 165 cards" });
    await toast.waitFor();
    const bounds = await toast.boundingBox();
    assert.equal(bounds.x + bounds.width, page.viewportSize().width - 16);
    // Clear of the bottom bar; the selection actions sit in the top bar.
    assert.ok(bounds.y + bounds.height < (await page.getByText("165 selected", { exact: true }).boundingBox()).y);
    assert.equal(await toast.count(), 1);
    assert.equal((await call("browse_cards", { query: { flag: 1 } })).total, 165);

    await toast.getByRole("button", { name: "Undo" }).click();
    await toast.waitFor({ state: "hidden" });
    assert.equal((await call("browse_cards", { query: { flag: 1 } })).total, 0);
    await page.getByText("165 selected", { exact: true }).waitFor();
  }));

test("a 27,500-card edit and undo return small receipts and yield to the browser", () =>
  withTable(async ({ call, calls, grid, page, search }) => {
    await search.fill('"Satellites are in orbit" -moon');
    await page.getByText("27,500 cards", { exact: true }).waitFor();
    await grid.locator("[data-loaded=true]").first().click();
    await page.keyboard.press(`${mod}+a`);
    await page.getByText("27,500 selected", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Flag", exact: true }).click();
    await page.evaluate(() => {
      const cards = document.querySelector(".card-browser");
      window.framesWhileWriting = 0;
      const tick = () => {
        if (cards.getAttribute("aria-busy") === "true") window.framesWhileWriting++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const startEdit = performance.now();
    await page.getByRole("menuitemradio", { name: "Red", exact: true }).click();
    const toast = page.locator("[data-sonner-toast]").filter({ hasText: "Flagged 27,500 cards" });
    await toast.waitFor();
    const uiEdit = performance.now() - startEdit;
    assert.equal((await call("browse_cards", { query: { flag: 1 } })).total, 27500);
    const firstFlag = grid.getByLabel("Red flag", { exact: true }).first();
    await firstFlag.waitFor();
    const startUndo = performance.now();
    await toast.getByRole("button", { name: "Undo" }).click();
    await firstFlag.waitFor({ state: "hidden" });
    const uiUndo = performance.now() - startUndo;
    assert.equal((await call("browse_cards", { query: { flag: 1 } })).total, 0);

    const edit = calls.find(entry => entry.command === "set_card_browser_state");
    const undo = calls.find(entry => entry.command === "undo_card_browser_state");
    assert.ok(edit?.bytes < 256 && undo?.bytes < 256);
    assert.ok(await page.evaluate(() => window.framesWhileWriting > 0));
    console.log(`Cards 27,500 edit/undo ms, bridge ${edit.ms.toFixed(0)}/${undo.ms.toFixed(0)}, UI ${uiEdit.toFixed(0)}/${uiUndo.toFixed(0)}`);
  }, { count: 30000 }));

test("Set due date uses the first valid study-day minute in a DST gap", () =>
  withTable(async ({ call, page, grid }) => {
    await call("set_study_options", { patch: { dayStartHour: 3 } });
    await grid.locator('[data-card-row="orbit-000"]').click();
    await page.getByRole("button", { name: "More card actions" }).click();
    await page.getByRole("menuitem", { name: "Set due date…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox").fill("1");
    await dialog.getByRole("button", { name: "Set due date" }).click();
    await page.locator("[data-sonner-toast]").filter({ hasText: "Changed due date for 1 card" }).waitFor();
    const { schedule } = await call("card_history", { cardId: "orbit-000" });
    assert.equal(schedule.dueAt, Date.parse("2026-09-27T03:45:00+13:45"));
  }, { timezoneId: "Pacific/Chatham", now: new Date("2026-09-26T12:00:00+12:45") }));

test("Cards shows its initial sort, the full due year and newest reviews first", () =>
  withTable(async ({ call, page, grid }) => {
    const id = "orbit-000";
    const dueAt = Date.parse("2027-02-16T12:00:00Z");
    const reviewTimes = ["2026-12-01", "2026-12-05", "2026-12-19"].map(date => Date.parse(date));
    const { schedule } = await call("card_history", { cardId: id });
    const fsrsModel = "fsrs-7";
    await call("import_card_history", { histories: [{
      card_id: id, fsrs_model: fsrsModel,
      card: { ...schedule, dueAt, state: 2, scheduleStatus: "review", reps: 3, lastReviewAt: reviewTimes[2] },
      logs: reviewTimes.map((reviewTime, index) => ({ ...schedule, fsrsModel, reviewTime, rating: index + 2 })),
    }] });
    await page.evaluate(async () => {
      const { cardsChanged } = await import("/src/lib/card-events.ts");
      cardsChanged();
    });
    const sort = grid.getByRole("columnheader", { name: "Created" });
    assert.equal(await sort.getAttribute("aria-sort"), "descending");
    const row = grid.locator(`[data-card-row="${id}"]`);
    const due = row.getByText("Feb 16, 2027", { exact: true });
    await due.waitFor();
    assert.ok(await due.evaluate(cell => cell.scrollWidth <= cell.clientWidth));
    // Clicking a row opens its details.
    await row.click();
    await page.getByRole("button", { name: "Hide card details" }).waitFor();
    const history = page.getByRole("table");
    await history.getByText("Dec 19, 2026").waitFor();
    const dates = await history.locator("tbody tr td:first-child").allTextContents();
    assert.deepEqual(dates, ["Dec 19, 2026", "Dec 5, 2026", "Dec 1, 2026"]);
    if (process.env.CARD_TABLE_PROOF_DIR) {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark");
        await page.screenshot({ path: `${process.env.CARD_TABLE_PROOF_DIR}/cards-round-2-${colorScheme}.png`, animations: "disabled" });
      }
    }
  }, { timezoneId: "UTC", now: new Date("2026-12-22T12:00:00Z"), width: 1280 }));

test("closing selection menus and dialogs restores the grid shortcuts", () =>
  withTable(async ({ grid, page }) => {
    const rows = grid.locator("[data-loaded=true]");
    await rows.first().click();
    const selection = page.getByRole("group", { name: "Selection actions" });
    const pressDown = async index => {
      await page.locator(".cards-grid:focus").waitFor();
      await page.keyboard.press("ArrowDown");
      await rows.nth(index).and(grid.locator('[aria-selected="true"]')).waitFor();
    };

    await selection.getByRole("button", { name: "Flag", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Red", exact: true }).click();
    await pressDown(1);
    await selection.getByRole("button", { name: "More card actions" }).click();
    await page.getByRole("menuitem", { name: "Set due date…" }).click();
    await page.getByRole("dialog", { name: "Set due date" }).waitFor();
    await page.keyboard.press("Escape");
    await pressDown(2);
    await selection.getByRole("button", { name: "Suspend", exact: true }).click();
    await pressDown(3);
    await selection.getByRole("button", { name: "More card actions" }).click();
    await page.getByRole("menuitem", { name: "Export cards…" }).click();
    await page.getByRole("dialog", { name: "Export cards" }).waitFor();
    await page.keyboard.press("Escape");
    await pressDown(4);
  }, { count: 6 }));

test("Open imported cards shows only the cards saved by the import, across modules", () => {
  const schedule = { kind: "new", suspended: false, intervalDays: 0, ease: 2.5, reps: 0, lapses: 0, reviews: [] };
  const ankiSession = {
    sourceId: "test-math", fileName: "study.apkg",
    package: {
      decks: [{ id: 1, name: "Algebra", cardCount: 2 }, { id: 2, name: "Physics", cardCount: 1 }],
      media: [], warnings: [],
      items: [
        { noteId: 1, deckId: 1, notetype: "Cloze", kind: "cloze", text: "Solve \\( {{c1::x}} \\) when \\( {{c2::n}} + 1 = 2 \\)", extra: "",
          cards: [{ ...schedule, ord: 0 }, { ...schedule, ord: 1 }] },
        { noteId: 2, deckId: 2, notetype: "Basic", kind: "basic", front: "Unit of force?", back: "Newton", extra: "", reversed: false,
          cards: [{ ...schedule, ord: 0 }] },
      ],
    },
  };
  return withTable(async ({ page, grid, search }) => {
    const review = page.locator('[data-sidebar="sidebar"]').getByRole("button", { name: /^Review\b/ });
    await review.locator('[aria-label$="3 new"]').waitFor();
    await page.getByRole("button", { name: "Add module", exact: true }).click();
    await page.getByRole("menuitem", { name: "Import cards…" }).click();
    await page.getByRole("button", { name: /Anki package/ }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByText("Import details", { exact: true }).click();
    await page.getByText("A cloze that hid part of a formula was skipped. The formula stayed in the note.").waitFor();
    await page.getByRole("button", { name: "Import 2 cards", exact: true }).click();
    await page.getByText("Imported 2 modules and 2 cards.", { exact: true }).waitFor();
    await page.getByText("Left out 1 other card.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Open imported cards" }).click();
    await page.waitForURL(/\/cards\?imported=/);
    await review.locator('[aria-label$="5 new"]').waitFor();
    await page.getByText("2 cards", { exact: true }).waitFor();
    await grid.getByRole("gridcell", { name: "Algebra" }).waitFor();
    await grid.getByRole("gridcell", { name: "Physics" }).waitFor();
    if (process.env.CARD_TABLE_PROOF_DIR) {
      for (const colorScheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme });
        await page.waitForFunction(dark => document.documentElement.classList.contains("dark") === dark, colorScheme === "dark");
        await page.screenshot({ path: `${process.env.CARD_TABLE_PROOF_DIR}/imported-cards-${colorScheme}.png`, animations: "disabled" });
      }
    }
    await search.fill("force");
    await page.getByText("1 card", { exact: true }).waitFor();
    assert.deepEqual(await grid.locator('[data-column="module"]').allTextContents(), ["Physics"]);
    await page.getByRole("button", { name: "Clear imported cards filter" }).click();
    await page.getByText("5 cards", { exact: true }).waitFor();
  }, { count: 3, width: 1280, ankiSession });
});

test("undo skips a deleted card and still reaches earlier edits", () =>
  withTable(async ({ call, page, grid, moduleId, cards }) => {
    const toast = page.locator("[data-sonner-toast]");
    const surviving = grid.locator('[data-card-row="orbit-000"]');
    const deleted = grid.locator('[data-card-row="orbit-001"]');
    await surviving.click();
    await page.keyboard.press(`${mod}+1`);
    await toast.filter({ hasText: "Flagged 1 card" }).waitFor();
    await deleted.click({ modifiers: ["Shift"] });
    await page.getByText("2 selected", { exact: true }).waitFor();
    await page.keyboard.press(`${mod}+2`);
    await toast.filter({ hasText: "Flagged 2 cards" }).waitFor();

    await call("sync_cards", { moduleId, cards: cards.filter(card => card.id !== "orbit-001") });
    await page.keyboard.press(`${mod}+z`);
    await toast.filter({ hasText: "Available changes undone" }).waitFor();
    const flag = async () => (await call("browse_cards", { query: { cardIds: ["orbit-000"] } })).cards[0].metadata.flag;
    assert.equal(await flag(), 1);
    await page.keyboard.press(`${mod}+z`);
    await page.waitForFunction(async () => {
      const page = await window.rustCall("browse_cards", { query: { cardIds: ["orbit-000"] } });
      return page.cards[0]?.metadata.flag === 0;
    });
  }));

test("Back from a card's note restores the grid search, sort, scroll and selection", () =>
  withTable(async ({ page, grid, search, moduleId }) => {
    await search.fill("orbit");
    await page.locator('.cards-grid[aria-busy="false"]').waitFor();
    await grid.getByRole("button", { name: "Question", exact: true }).click();
    await grid.getByRole("columnheader", { name: /Question/ }).and(grid.locator('[aria-sort="ascending"]')).waitFor();
    await grid.and(page.locator('[aria-busy="false"]')).waitFor();
    await grid.locator("[data-loaded=true]").first().click();
    // Move beyond the first loaded page using the grid's normal End shortcut.
    // An nth-row locator can change identity while wheel scrolling replaces rows.
    await page.keyboard.press("End");
    const target = grid.locator('[data-card-row="orbit-099"][data-loaded="true"][aria-selected="true"]');
    await target.waitFor();
    const scrollTop = await grid.evaluate(element => element.scrollTop);
    assert.ok(scrollTop > 3000);
    await page.keyboard.press("Enter");
    await page.waitForURL(new RegExp(`/${moduleId}$`));
    await page.locator(".tiptap").first().waitFor();

    await page.getByRole("button", { name: /^Back(?: to Cards)?$/ }).click();
    await page.waitForURL(url + "/cards");
    await target.waitFor();
    assert.equal(await search.inputValue(), "orbit");
    assert.equal(await grid.getByRole("columnheader", { name: /Question/ }).getAttribute("aria-sort"), "ascending");
    assert.equal(await grid.evaluate(element => element.scrollTop), scrollTop);
    await page.getByText("1 selected", { exact: true }).waitFor();
  }));

test("sync removes cards from the selection and confirmation checks the latest matches", () =>
  withTable(async ({ call, grid, page, search }) => {
    const ids = ["orbit-000", "orbit-001", "orbit-002"];
    const flag = (cardIds, value) => call("set_card_state", { cardIds, edits: [{ field: "flag", value }] });
    await flag(ids, 1);
    await search.fill("flag:1");
    await page.getByText("3 cards", { exact: true }).waitFor();
    await grid.locator("[data-loaded=true]").first().click();
    await page.keyboard.press(`${mod}+a`);
    await page.getByText("3 selected", { exact: true }).waitFor();
    await page.getByRole("button", { name: "More card actions" }).click();
    await page.getByRole("menuitem", { name: "Forget…" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("heading", { name: "Forget 3 cards?" }).waitFor();
    await flag([ids[0]], 2);
    await page.evaluate(async () => {
      const { cardsChanged } = await import("/src/lib/card-events.ts");
      cardsChanged();
    });
    await page.getByText("2 selected", { exact: true }).waitFor();
    await dialog.getByRole("heading", { name: "Forget 2 cards?" }).waitFor();
    // A second change lands immediately before the dialog is confirmed.
    await flag([ids[1]], 2);
    await dialog.getByRole("button", { name: "Forget cards" }).click();
    await page.locator("[data-sonner-toast]").filter({ hasText: "Reset 1 card" }).waitFor();
    const { cards } = await call("browse_cards", { query: { cardIds: ids } });
    assert.deepEqual(cards.map(card => card.metadata.resetAt !== null), [false, false, true]);
  }));

test("removing a flashcard from Cards keeps its note text and the other cards", () =>
  withTable(async ({ page, grid, moduleId }) => {
    await grid.getByText("Orbit 0 question", { exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove flashcard…" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Remove flashcard" }).click();
    await page.getByText("2 cards", { exact: true }).waitFor();
    await page.goto(`${url}/${moduleId}`);
    const paragraphs = page.locator(".ProseMirror p");
    await paragraphs.first().waitFor();
    assert.equal(await paragraphs.first().textContent(), "Orbit 0 question Moon only");
    assert.match(await paragraphs.nth(1).textContent(), / :: /);
  }, { count: 3 }));

test("the note Review button follows section focus including nested headings", () =>
  withTable(async ({ page, moduleId }) => {
    await page.goto(`${url}/${moduleId}`);
    const editor = page.locator(".ProseMirror").first();
    await editor.locator("p").first().waitFor();
    await editor.evaluate(element => element.editor.commands.setContent(
      "<h1>Europe</h1><p>France :: Paris</p><h2>Italy</h2><p>Italy :: Rome</p><h1>Asia</h1><p>Japan :: Tokyo</p>"
    ));
    const review = page.locator("a").filter({ hasText: "Review" }).last();
    await editor.locator("h1").first().hover();
    await page.getByLabel("Focus on this section", { exact: true }).first().click();
    await review.filter({ hasText: /2$/ }).waitFor();
    await review.click();
    await page.getByLabel("Review card", { exact: true }).waitFor();
    assert.deepEqual(JSON.parse(new URL(page.url()).searchParams.get("section")), ["Europe"]);
    assert.match(await page.getByLabel("Review card", { exact: true }).innerText(), /France|Italy/);
  }, { count: 3 }));
