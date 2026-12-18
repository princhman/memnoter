import { browserHarness } from "./support/browser.mjs";
// Card text without an id gets one when its note loads, either opened or
// checked in the background. That id must be saved into the note, or every
// launch makes a new card and the old one loses its review history. Runs the
// app in WebKit against a fake Tauri backend that keeps saves in memory.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";

const { createServer, webkit } = browserHarness(import.meta.url);

const root = fileURLToPath(new URL("..", import.meta.url));
let server, browser, url;

before(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    server: { port: 0, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  browser = await webkit.launch();
  url = `http://localhost:${server.httpServer.address().port}`;
});

after(async () => {
  await browser?.close();
  await server?.close();
});

// A note with one basic card, written before cards had ids.
function noteWithoutIds() {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "Question :: answer");
  paragraph.insert(0, [text]);
  doc.getXmlFragment("default").insert(0, [paragraph]);
  return [{ id: 1, bytes: Array.from(Y.encodeStateAsUpdate(doc)) }];
}

// One app launch at `route`: returns what it saved and the cards it synced.
async function launch(route, updates) {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.addInitScript((updates) => {
    let callbacks = 0;
    window.__saved = [];
    window.__synced = [];
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return callbacks;
        if (command === "modules") return [{ id: "m1", name: "Demo" }];
        if (command === "get_content") return { state: [], updates, files: [] };
        if (command === "unindexed_card_modules") {
          return window.__synced.length ? [] : [{ id: "m1", name: "Demo" }];
        }
        if (command === "add_update") {
          window.__saved.push(args.bytes);
          return { id: 100 + window.__saved.length, bytes: args.bytes };
        }
        if (command === "sync_cards") {
          window.__synced.push(args.cards.map((card) => card.id));
          return [];
        }
        if (["due_counts", "due_cards", "search_notes", "unindexed_modules"].includes(command)) {
          return [];
        }
        return null;
      } } });

  }, updates);
  await page.goto(`${url}${route}`);
  await page.waitForFunction(() => window.__synced.length > 0);
  // Let any save that follows the sync land.
  await page.waitForTimeout(500);
  const result = await page.evaluate(() => ({
    saved: window.__saved,
    synced: window.__synced.at(-1),
  }));
  await page.close();
  return result;
}

function savedCardId(updates) {
  const doc = new Y.Doc();
  for (const { bytes } of updates) Y.applyUpdate(doc, Uint8Array.from(bytes));
  return doc.getXmlFragment("default").get(0).getAttribute("cardId");
}

for (const [name, route] of [
  ["opening the note", "/m1"],
  ["the background check", "/"],
]) {
  test(`${name} saves the id it gives a card`, async () => {
    const updates = noteWithoutIds();
    const first = await launch(route, updates);
    assert.equal(first.synced.length, 1);
    for (const bytes of first.saved) updates.push({ id: updates.length + 1, bytes });
    assert.equal(savedCardId(updates), first.synced[0]);

    const second = await launch(route, updates);
    assert.deepEqual(second.synced, first.synced);
    assert.equal(second.saved.length, 0);
  });
}

let harnessBuilt = false;

async function withCore(run, invoke = (command, args, call) => call(command, args), { mac = false, windows = false } = {}) {
  const workspace = fileURLToPath(new URL("../../..", import.meta.url));
  if (!harnessBuilt) execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], {
    cwd: workspace, env: { ...process.env, CARGO_BUILD_JOBS: "4" }, stdio: "pipe",
  });
  harnessBuilt = true;
  const child = spawn(join(workspace, "target/debug/examples/command-harness"), [], { stdio: ["pipe", "pipe", "inherit"] });
  const exit = once(child, "exit");
  const pending = [];
  createInterface({ input: child.stdout }).on("line", line => pending.shift()(JSON.parse(line)));
  const call = async (command, args = {}) => {
    const response = await new Promise(resolve => {
      pending.push(resolve);
      child.stdin.write(JSON.stringify({ command, args }) + "\n");
    });
    if (response.error) throw new Error(response.error.message ?? response.error);
    return response.value;
  };

  const page = await browser.newPage();
  let db;
  try {
    const source = await call("create_module", { name: "Geography" });
    const destination = await call("create_module", { name: "Travel" });
    db = new DatabaseSync(join(tmpdir(), `memnoter-harness-${child.pid}`, "main.db"), { readOnly: true });
    const log = db.prepare("select rating, review_time from review_log where card_id = ?");
    await page.exposeFunction("rustCall", (command, args) => {
      if (command.startsWith("plugin:") || command === "set_editor_history") return 1;
      return invoke(command, args, call);
    });
    await page.addInitScript(({ mac, windows }) => {
      if (mac) {
        Object.defineProperty(navigator, "platform", { value: "MacIntel" });
        Object.defineProperty(navigator, "maxTouchPoints", { value: 0 });
      }
      if (windows) {
        Object.defineProperty(navigator, "platform", { value: "Win32" });
        Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" });
      }
      window.installTestBridge({ tauri: { invoke: (command, args) => window.rustCall(command, args) } });
    }, { mac, windows });
    const editor = page.locator('.tiptap[contenteditable="true"]');
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    const schedules = async (moduleId, count) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const cards = await call("card_schedules", { moduleId });
        if (cards.length === count) return cards;
        await delay(50);
      }
      assert.fail(`Expected ${count} synced cards in ${moduleId}`);
    };

    const open = async moduleId => {
      await page.goto(`${url}/${moduleId}`);
      await editor.click();
    };
    const travel = async () => {
      await page.getByRole("link", { name: "Travel", exact: true }).click();
      await editor.click();
    };
    const grade = card => page.evaluate(async stored => {
      const { getScheduler, scheduleReview } = await import("/src/lib/fsrs.ts");
      const { card, log } = scheduleReview(await getScheduler(), stored, 4, Date.now());
      await window.rustCall("review_card", { cardId: stored.id, expectedReps: 0, card, log });
    }, card);
    const reviewAll = async (moduleId, count) => {
      await schedules(moduleId, count);
      const cards = await call("due_cards", { moduleId, now: Number.MAX_SAFE_INTEGER });
      for (const card of cards) await grade(card);
      return schedules(moduleId, count);
    };
    const select = (from, to) => editor.evaluate((el, range) => el.editor.commands.setTextSelection(range), { from, to });
    const key = key => page.keyboard.press(key);
    await run({ page, editor, mod, source, destination, call, schedules, log, open, travel, grade, reviewAll, select, key });
  } finally {
    db?.close();
    await page.close();
    child.stdin.end();
    await exit;
  }
}

test("the first cut paste keeps cloze history across and within notes, while copies are new", () =>
  withCore(async ({ page, editor, mod, source, destination, call, schedules, log, grade, open, travel }) => {
    await open(source);
    await page.keyboard.type("{{Paris}} and {{France}}");
    await schedules(source, 2);
    const cards = await call("due_cards", { moduleId: source, now: Number.MAX_SAFE_INTEGER });
    const paris = cards.find(({ back }) => back.some(part => part.type === "cloze" && part.children.map(child => child.text).join("") === "Paris"));
    assert.ok(paris, JSON.stringify({ cards, text: await editor.textContent() }));
    const france = cards.find(card => card.id !== paris.id);
    await grade(paris);
    const initial = (await schedules(source, 2)).find(card => card.id === paris.id);
    const review = log.get(paris.id);
    assert.equal(review.rating, 4);

    await editor.evaluate(el => el.editor.commands.setTextSelection({ from: 1, to: 10 }));
    await page.waitForFunction(() => window.getSelection()?.toString().includes("{{Paris}}"));
    await page.keyboard.press(`${mod}+x`);
    assert.equal(await editor.evaluate(el => el.editor.getText()), " and {{France}}");
    const [remaining] = await schedules(source, 1);
    assert.equal(remaining.id, france.id);

    await travel();
    await page.keyboard.press(`${mod}+v`);
    const [moved] = await schedules(destination, 1);
    assert.notEqual(moved.id, paris.id);
    assert.deepEqual(moved, { ...initial, id: moved.id });
    assert.deepEqual(log.get(moved.id), review);
    assert.equal(log.get(paris.id), undefined);

    // End doesn't move to the line end on macOS; place the caret explicitly.
    await editor.evaluate(el => el.editor.commands.focus("end"));
    await page.waitForFunction(() => window.getSelection()?.isCollapsed);
    await page.keyboard.type(" and ");
    await page.keyboard.press(`${mod}+v`);
    const repeated = await schedules(destination, 2);
    assert.deepEqual(repeated.find(card => card.id === moved.id), moved);
    assert.equal(repeated.find(card => card.id !== moved.id).lastReviewAt, null);

    await editor.evaluate(el => el.editor.commands.setTextSelection({ from: 1, to: 10 }));
    await page.waitForFunction(() => window.getSelection()?.toString().includes("{{Paris}}"));
    await page.keyboard.press(`${mod}+c`);
    // End doesn't move to the line end on macOS; place the caret explicitly.
    await editor.evaluate(el => el.editor.commands.focus("end"));
    await page.waitForFunction(() => window.getSelection()?.isCollapsed);
    await page.keyboard.type(" and ");
    await page.keyboard.press(`${mod}+v`);
    const copied = await schedules(destination, 3);
    assert.deepEqual(copied.filter(card => card.lastReviewAt !== null), [moved]);

    await editor.evaluate(el => el.editor.commands.setTextSelection({ from: 1, to: 10 }));
    await page.waitForFunction(() => window.getSelection()?.toString().includes("{{Paris}}"));
    await page.keyboard.press(`${mod}+x`);
    await schedules(destination, 2);
    // End doesn't move to the line end on macOS; place the caret explicitly.
    await editor.evaluate(el => el.editor.commands.focus("end"));
    await page.waitForFunction(() => window.getSelection()?.isCollapsed);
    await page.keyboard.type(" and ");
    await page.keyboard.press(`${mod}+v`);
    const repasted = await schedules(destination, 3);
    const movedAgain = repasted.find(card => card.lastReviewAt !== null);
    assert.ok(movedAgain);
    assert.notEqual(movedAgain.id, moved.id);
    assert.deepEqual(movedAgain, { ...initial, id: movedAgain.id });
    assert.deepEqual(log.get(movedAgain.id), review);
    assert.deepEqual(repasted.filter(card => card.id !== movedAgain.id), copied.filter(card => card.id !== moved.id));
  }));


test("a spent cut cannot recover the history of its deleted first paste", () =>
  withCore(async ({ page, editor, source, destination, schedules, reviewAll, open, travel, select, key, mod }) => {
    await open(source);
    await page.keyboard.type("{{Paris}}");
    await reviewAll(source, 1);
    await select(1, 10);
    await key(`${mod}+x`);
    await schedules(source, 0);
    await travel();
    await page.keyboard.type("Capital: ");
    await key(`${mod}+v`);
    const [first] = await schedules(destination, 1);
    assert.ok(first.lastReviewAt);
    await select(10, 19);
    await key("Backspace");
    assert.equal(await editor.evaluate(el => el.editor.getText()), "Capital: ");
    await schedules(destination, 0);
    await key(`${mod}+v`);
    const [second] = await schedules(destination, 1);
    assert.notEqual(second.id, first.id);
    assert.equal(second.lastReviewAt, null);
  }));

for (const acrossNotes of [false, true]) {
  test(`cutting formula source keeps the cloze and its history ${acrossNotes ? "across notes" : "in its original block"}`, () =>
    withCore(async ({ editor, source, destination, schedules, reviewAll, log, open, travel, select, key, mod }) => {
      await open(source);
      await editor.evaluate(el => el.editor.commands.setContent({
        type: "doc",
        content: [{ type: "mathBlock", attrs: { cloze: true }, content: [{ type: "text", text: "a + b" }] }],
      }));
      const [before] = await reviewAll(source, 1);
      const review = log.get(before.id);
      await select(1, 6);
      await key(`${mod}+x`);
      await schedules(source, 0);
      if (acrossNotes) await travel();
      await key(`${mod}+v`);
      const [after] = await schedules(acrossNotes ? destination : source, 1);
      assert.equal(await editor.evaluate(el => el.editor.state.doc.firstChild.type.name), "mathBlock");
      assert.notEqual(after.id, before.id);
      assert.deepEqual(after, { ...before, id: after.id });
      assert.deepEqual(log.get(after.id), review);
    }));
}

test("cutting and pasting multiple table cells moves each cloze's history", () =>
  withCore(async ({ editor, source, schedules, reviewAll, log, open, key, mod }) => {
    await open(source);
    await editor.evaluate(el => {
      const cell = text => ({
        type: "tableCell", content: [{ type: "paragraph", content: text ? [{ type: "text", text }] : [] }],
      });
      el.editor.commands.setContent({
        type: "doc",
        content: [{ type: "table", content: [{ type: "tableRow", content: [
          cell("{{Paris}}"), cell("{{Berlin}}"), cell(""), cell(""),
        ] }] }],
      });
    });
    const before = await reviewAll(source, 2);
    const history = cards => cards.map(({ id, ...schedule }) => ({ schedule, review: log.get(id) }))
      .sort((a, b) => a.schedule.lastReviewAt - b.schedule.lastReviewAt);
    const expected = history(before);
    const cellPositions = () => editor.evaluate(el => {
      const positions = [];
      el.editor.state.doc.descendants((node, pos) => {
        if (node.type.name === "tableCell") positions.push(pos);
      });
      return positions;
    });
    const selectCells = (anchorCell, headCell) => editor.evaluate((el, range) =>
      el.editor.commands.setCellSelection(range), { anchorCell, headCell });
    const [first, second] = await cellPositions();
    await selectCells(first, second);
    await key(`${mod}+x`);
    await schedules(source, 0);
    const [, , third, fourth] = await cellPositions();
    await selectCells(third, fourth);
    await key(`${mod}+v`);
    const after = await schedules(source, 2);
    const contents = await editor.evaluate(el => {
      const cells = [];
      el.editor.state.doc.descendants(node => {
        if (node.type.name === "tableCell") cells.push(node.textContent);
      });
      return cells;
    });
    assert.ok(after.every(card => !before.some(previous => previous.id === card.id)));
    const transferred = history(after);
    assert.ok(transferred.every(card => card.review), "each pasted cloze keeps a review log");
    assert.deepEqual(transferred, expected);
    assert.deepEqual(contents, ["", "", "{{Paris}}", "{{Berlin}}"]);
  }));

test("a successful save retry retires a cut card without another editor update", async () => {
  let failNextSave = false;
  let failed = false;
  let retried = false;
  await withCore(async ({ page, source, schedules, open, select, key, mod }) => {
    await open(source);
    await page.keyboard.type("{{Paris}}");
    await schedules(source, 1);
    await select(1, 10);
    failNextSave = true;
    await key(`${mod}+x`);
    await schedules(source, 0);
    assert.ok(failed && retried);
  }, async (command, args, call) => {
    if (command === "add_update" && failNextSave) {
      failNextSave = false;
      await delay(1100); // Let the card index start waiting for the failed write.
      failed = true;
      throw new Error("Transient test save failure");
    }
    const result = await call(command, args);
    if (command === "add_update" && failed) retried = true;
    return result;
  });
});

test("applying a backup file persists safe edits, supports undo, and keeps card review history", async () => {
  const original = ["Read chapter one.", "What is the capital of France? :: Paris", "Review again on Friday."];
  const edited = ["Read chapters one and two.", "What is the capital of France? :: Lyon", original[2]];
  const name = "Geography";
  const folder = await mkdtemp(join(await realpath(tmpdir()), "memnoter-backup-"));
  let failApplyUpdate = true;
  await withCore(async ({ page, editor, source, destination, call, schedules, log, grade, open }) => {
    const filename = `geography - ${source}.md`;
    const obsolete = `travel - ${destination}.md`;
    const backup = join(folder, "Memnoter Backup");
    const markdown = lines => lines.join("\n\n") + "\n";
    await call("write_local_backup", { folder, snapshot: { modules: {
      [source]: { kind: "ready", name, filename, markdown: markdown(original), attachments: {} },
      [destination]: { kind: "ready", name: "Travel", filename: obsolete, markdown: "\n", attachments: {} },
    } } });
    await call("delete_module", { moduleId: destination });
    await writeFile(join(backup, filename), markdown(edited));
    await writeFile(join(backup, obsolete), "External text");
    const doc = new Y.Doc();
    const paragraphs = original.map(value => {
      const block = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, value);
      block.insert(0, [text]);
      return block;
    });
    doc.getXmlFragment("default").insert(0, paragraphs);
    await call("add_update", { moduleId: source, bytes: Array.from(Y.encodeStateAsUpdate(doc)) });
    doc.destroy();
    await open(source);

    const [card] = await call("due_cards", { moduleId: source, now: Number.MAX_SAFE_INTEGER })
      .then(async cards => {
        if (cards.length) return cards;
        await schedules(source, 1);
        return call("due_cards", { moduleId: source, now: Number.MAX_SAFE_INTEGER });
      });
    await grade(card);
    const [reviewed] = await schedules(source, 1);
    const history = log.all(card.id);
    assert.equal(history.length, 1);

    const pace = () => process.env.PROOF_DIR ? delay(850) : Promise.resolve();
    const theme = process.env.BACKUP_PROOF_THEME === "dark" ? "dark" : "light";
    if (process.env.PROOF_DIR) await page.emulateMedia({ colorScheme: theme });
    await page.getByRole("link", { name: "Settings", exact: true }).click();
    const check = page.getByRole("button", { name: "Check backup for edits", exact: true });
    await check.scrollIntoViewIfNeeded();
    await pace();
    await check.click();
    const dialog = page.getByRole("dialog", { name: "Backup edits" });
    await dialog.getByText(filename, { exact: true }).waitFor();
    assert.equal(await dialog.getByText(edited[0], { exact: true }).count(), 0);
    await dialog.getByText(/Other edits in this file will be discarded/).waitFor();
    await dialog.getByText(obsolete, { exact: true }).waitFor();
    await pace();

    if (process.env.PROOF_DIR) {
      await dialog.screenshot({ path: join(process.env.PROOF_DIR, `backup-edits-${theme}.png`) });
    }

    const reset = dialog.getByRole("button", { name: `Reset backup ${obsolete}`, exact: true });
    await reset.click();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(await readFile(join(backup, obsolete), "utf8"), "External text");
    await reset.click();
    await dialog.getByRole("button", { name: "Confirm reset", exact: true }).click();
    await dialog.getByText(obsolete, { exact: true }).waitFor({ state: "detached" });
    await assert.rejects(readFile(join(backup, obsolete)), { code: "ENOENT" });
    await pace();
    await dialog.getByRole("button", { name: `Apply ${filename}`, exact: true }).click();
    await dialog.getByRole("alert").filter({ hasText: "Backup temporarily unavailable" }).waitFor();
    assert.equal(await readFile(join(backup, filename), "utf8"), markdown(edited));
    await dialog.getByRole("button", { name: "Retry backup update", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await editor.getByText(edited[0], { exact: true }).waitFor();
    assert.deepEqual(await call("read_local_backup_edits", { folder }), []);
    const exported = await readFile(join(backup, filename), "utf8");
    assert.ok(exported.includes(edited[0]) && exported.includes("Paris") && !exported.includes("Lyon"));
    assert.equal(await editor.getByText(original[2], { exact: true }).count(), 1);
    await pace();

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await editor.getByText(original[0], { exact: true }).waitFor();
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await editor.getByText(edited[0], { exact: true }).waitFor();
    await page.waitForFunction(async () => {
      const { saveQueue } = await import("/src/lib/saves.ts");
      return saveQueue.isIdle();
    });
    const persisted = await call("get_content", { moduleId: source });
    const saved = new Y.Doc();
    for (const bytes of [persisted.state, ...persisted.updates.map(update => update.bytes)]) {
      if (bytes.length) Y.applyUpdate(saved, Uint8Array.from(bytes));
    }
    const blocks = saved.getXmlFragment("default").toArray();
    assert.equal(blocks[0].get(0).toString(), edited[0]);
    assert.equal(blocks[1].getAttribute("cardId"), card.id);
    assert.equal(blocks[1].get(0).toString(), original[1]);
    assert.equal(blocks[2].get(0).toString(), original[2]);
    assert.deepEqual((await schedules(source, 1))[0], reviewed);
    assert.deepEqual(log.all(card.id), history);
    saved.destroy();
  }, (command, args, call) => {
    if (command === "local_backup_settings") return { enabled: false, folder };
    if (command === "local_backup_image_types") return {};
    if (command === "resolve_local_backup_edits" && failApplyUpdate &&
        args.reviewed.some(file => file.path.startsWith("geography - "))) {
      failApplyUpdate = false;
      throw new Error("Backup temporarily unavailable");
    }
    return call(command, args);
  }, { mac: true }).finally(() => rm(folder, { recursive: true, force: true }));
});

for (const splitByHeading of [false, true]) {
  test(`desktop applies a file-only edit and shows conflicts and missing files (${splitByHeading ? "headings" : "whole note"})`, async () => {
    const folder = await mkdtemp(join(await realpath(tmpdir()), "memnoter-backup-"));
    const root = join(folder, "Memnoter Backup");
    let applied = 0;
    let lastBackupWrite;
    let writes = 0;
    try {
      await withCore(async ({ page, source, call, editor, open, schedules, reviewAll, log }) => {
        const original = "Review the maps on Friday.";
        const firstEdit = "Review the maps on Monday.";
        const local = "Review the maps on Saturday.";
        const external = "Review the maps on Sunday.";
        const doc = new Y.Doc();
        const cardId = "00000000-0000-0000-0000-000000000431";
        const fragment = doc.getXmlFragment("default");
        if (splitByHeading) {
          const heading = new Y.XmlElement("heading");
          fragment.insert(0, [heading]);
          heading.setAttribute("level", 1);
          heading.setAttribute("data-toc-id", "maps");
          const text = new Y.XmlText();
          heading.insert(0, [text]);
          text.insert(0, "Maps");
        }
        for (const [value, id] of [[original], ["Capital of France? :: Paris", cardId]]) {
          const paragraph = new Y.XmlElement("paragraph");
          fragment.insert(fragment.length, [paragraph]);
          if (id) paragraph.setAttribute("cardId", id);
          const text = new Y.XmlText();
          paragraph.insert(0, [text]);
          text.insert(0, value);
        }
        await call("add_update", { moduleId: source, bytes: Array.from(Y.encodeStateAsUpdate(doc)) });
        doc.destroy();
        await open(source);
        const [reviewed] = await reviewAll(source, 1);
        const history = log.all(cardId);
        assert.equal(history.length, 1);

        const filename = splitByHeading ? `geography - ${source}/0001 - Maps.md` : `geography - ${source}.md`;
        const path = join(root, filename);
        const dialog = page.getByRole("dialog", { name: "Backup edits" });
        const until = async predicate => {
          for (let attempt = 0; attempt < 100 && !await predicate(); attempt++) await delay(50);
          assert.ok(await predicate());
        };
        await until(() => writes > 0);
        const exported = await readFile(path, "utf8");
        await writeFile(path, exported.replace(original, firstEdit));
        await editor.getByText(firstEdit, { exact: true }).waitFor();
        await until(() => writes > 1);
        assert.equal(applied, 1);
        assert.equal(await dialog.count(), 0);
        assert.equal(await editor.evaluate(el => el === document.activeElement), true);

        await editor.evaluate((el, { original, local }) => {
          const { state, view } = el.editor;
          state.doc.forEach((block, pos) => {
            if (block.textContent === original) {
              view.dispatch(state.tr.insertText(local, pos + 1, pos + block.nodeSize - 1));
            }
          });
        }, { original: firstEdit, local });
        await page.evaluate(async () => {
          const { flushSaves } = await import("/src/lib/saves.ts");
          if (!await flushSaves()) throw new Error("Failed to save local edit");
        });
        await writeFile(path, exported.replace(original, external));
        await dialog.getByText("Both the note and the backup file changed.").waitFor();
        assert.equal(applied, 1);
        assert.equal(await editor.getByText(local, { exact: true }).count(), 1);
        await dialog.getByText(`− ${local}`, { exact: true }).waitFor();
        await dialog.getByText(`+ ${external}`, { exact: true }).waitFor();
        await dialog.getByRole("button", { name: `Apply ${filename}`, exact: true }).click();
        await dialog.waitFor({ state: "hidden" });
        await editor.getByText(external, { exact: true }).waitFor();

        const moved = join(root, "Renamed in Obsidian.md");
        await rename(path, moved);
        await writeFile(join(root, "New in Obsidian.md"), "Independent note");
        await dialog.getByText(/This file was deleted or moved/).waitFor();
        assert.equal(await dialog.getByText("Renamed in Obsidian.md", { exact: true }).count(), 0);
        assert.equal(await dialog.getByText("New in Obsidian.md", { exact: true }).count(), 0);
        await call("write_local_backup", lastBackupWrite);
        await assert.rejects(readFile(path), { code: "ENOENT" });
        assert.equal(await readFile(moved, "utf8"), exported.replace(original, external));
        assert.equal(await editor.getByText(external, { exact: true }).count(), 1);
        assert.deepEqual((await schedules(source, 1))[0], reviewed);
        assert.deepEqual(log.all(cardId), history);
      }, async (command, args, call) => {
        if (command === "local_backup_settings") return { folder, enabled: true, splitByHeading };
        if (command === "local_backup_image_types") return {};
        const result = await call(command, args);
        if (command === "apply_local_backup_edits") applied++;
        if (command === "write_local_backup") {
          lastBackupWrite = args;
          writes++;
        }
        return result;
      }, { mac: true });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}

for (const [name, kind] of [
  ["a recent local edit requires review even when the backup includes it", "recent"],
  ["an empty backup file requires review", "empty"],
  ["a truncated backup file requires review", "truncated"],
  ["a truncated backup file that keeps most of the note requires review", "prefix"],
  ["a heading title that changes the backup path requires review", "heading"],
]) {
  test(name, async () => {
    const folder = await mkdtemp(join(await realpath(tmpdir()), "memnoter-backup-"));
    const root = join(folder, "Memnoter Backup");
    const splitByHeading = kind === "heading";
    let imports = 0;
    let finishExport;
    const exported = new Promise(resolve => { finishExport = resolve; });
    try {
      await withCore(async ({ page, source, call, editor, open }) => {
        const original = "Keep the detailed notes about the original map and its landmarks.";
        const doc = new Y.Doc();
        const fragment = doc.getXmlFragment("default");
        if (splitByHeading) {
          const heading = new Y.XmlElement("heading");
          fragment.insert(0, [heading]);
          heading.setAttribute("level", 1);
          heading.setAttribute("data-toc-id", "maps");
          const title = new Y.XmlText();
          heading.insert(0, [title]);
          title.insert(0, "Maps");
        }
        const paragraph = new Y.XmlElement("paragraph");
        fragment.insert(fragment.length, [paragraph]);
        const text = new Y.XmlText();
        paragraph.insert(0, [text]);
        text.insert(0, original);
        await call("add_update", { moduleId: source, bytes: Array.from(Y.encodeStateAsUpdate(doc)) });
        doc.destroy();
        await open(source);
        const backup = await exported;
        let expected = original;
        if (kind === "recent") {
          await page.clock.setFixedTime(new Date());
          await editor.evaluate(el => el.editor.commands.setTextSelection(el.editor.state.doc.content.size - 1));
          await page.keyboard.type(" Recently revised.");
          expected += " Recently revised.";
          await editor.getByText(expected, { exact: true }).waitFor();
          await page.evaluate(async () => {
            const { flushSaves } = await import("/src/lib/saves.ts");
            if (!await flushSaves()) throw new Error("Failed to save local edit");
          });
          const content = await call("get_content", { moduleId: source });
          const saved = new Y.Doc();
          for (const bytes of [content.state, ...content.updates.map(update => update.bytes)]) {
            if (bytes.length) Y.applyUpdate(saved, Uint8Array.from(bytes));
          }
          backup.snapshot.modules[source].markdown = expected + "\n";
          backup.snapshot.modules[source].note_revision = Buffer.from(Y.encodeSnapshot(Y.snapshot(saved))).toString("hex");
          saved.destroy();
          assert.deepEqual(await call("write_local_backup", backup), []);
        }
        const filename = splitByHeading ? `geography - ${source}/0001 - Maps.md` : `geography - ${source}.md`;
        const path = join(root, filename);
        const baseline = await readFile(path, "utf8");
        assert.ok(baseline.includes(expected));
        const external = kind === "empty" ? ""
          : kind === "truncated" ? "Keep\n"
          : kind === "prefix" ? original.slice(0, original.lastIndexOf(" and ")) + "\r\n"
          : kind === "heading" ? baseline.replace("# Maps", "# Travel")
          : baseline.replace("original map", "updated map");
        if (kind === "prefix") assert.ok(external.trimEnd().length > baseline.trimEnd().length / 2);
        await writeFile(path, external);
        const dialog = page.getByRole("dialog", { name: "Backup edits" });
        await dialog.getByRole("button", { name: `Apply ${filename}`, exact: true }).waitFor({ timeout: 12_000 });
        if (kind === "recent") {
          await dialog.getByText("Automatic apply paused because of recent activity in Memnoter.").waitFor();
          assert.equal(await dialog.getByText("Both the note and the backup file changed.").count(), 0);
        }
        assert.equal(imports, 0);
        assert.equal(await editor.getByText(expected, { exact: true }).count(), 1);
        assert.equal(await readFile(path, "utf8"), external);
        if (splitByHeading) {
          assert.equal(await editor.evaluate(el => el.editor.state.doc.firstChild.textContent), "Maps");
          await assert.rejects(readFile(join(root, `geography - ${source}/0001 - Travel.md`)), { code: "ENOENT" });
        }
      }, async (command, args, call) => {
        if (command === "local_backup_settings") return { folder, enabled: true, splitByHeading };
        if (command === "local_backup_image_types") return {};
        if (command === "apply_local_backup_edits") imports++;
        const result = await call(command, args);
        if (command === "write_local_backup") finishExport(args);
        return result;
      }, { mac: true });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}

for (const [name, change] of [
  ["a split backup edit applies to an unchanged note with a unique heading ID", "unchanged"],
  ["split backup files apply together with one undo and preserve card review history", "batch"],
  ["pending backup edits from the all-heading layout apply to both H1 and H2", "old-layout"],
  ["mixed-layout backup edits with the same section number apply together", "mixed-layout"],
  ["a split backup edit rejects an identical replacement with the same heading ID", "replace"],
  ["a split backup edit rejects a delete-only update with the same editor content", "delete-only"],
  ["a split backup edit without a Yjs revision stays visible and read-only", "legacy"],
  ["a split backup edit stays read-only when identical headings are reordered", "move"],
  ["a split backup edit cannot target the identical sibling of a deleted heading", "delete"],
  ["a split backup edit cannot target a copy that inherits the original heading ID", "copy"],
]) {
  test(name, async () => {
    const mixedLayout = change === "mixed-layout";
    const startWithOldLayout = change === "old-layout" || mixedLayout;
    const folder = await mkdtemp(join(await realpath(tmpdir()), "memnoter-backup-"));
    let enabled = true;
    let h1Export;
    let finishExport;
    const exportFinished = new Promise(resolve => { finishExport = resolve; });
    try {
      await withCore(async ({ page, source, call, open, editor, schedules, grade, log }) => {
        const doc = new Y.Doc();
        const fragment = doc.getXmlFragment("default");
        for (const id of mixedLayout ? ["original", "sibling", "travel"] : ["original", "sibling"]) {
          const heading = new Y.XmlElement("heading");
          heading.setAttribute("level", startWithOldLayout && id === "sibling" ? 2 : 1);
          heading.setAttribute("data-toc-id", id);
          const text = new Y.XmlText();
          text.insert(0, id === "travel" ? "Travel" : "Maps");
          heading.insert(0, [text]);
          fragment.push([heading]);
        }
        if (change === "batch") {
          const cardBlock = new Y.XmlElement("paragraph");
          cardBlock.setAttribute("cardId", "00000000-0000-0000-0000-000000000409");
          const cardText = new Y.XmlText();
          cardText.insert(0, "Capital of France? :: Paris");
          cardBlock.insert(0, [cardText]);
          fragment.insert(1, [cardBlock]);
        }
        await call("add_update", { moduleId: source, bytes: Array.from(Y.encodeStateAsUpdate(doc)) });
        await open(source);

        const relativePath = `geography - ${source}/0001 - Maps.md`;
        const file = join(folder, "Memnoter Backup", relativePath);
        await exportFinished;
        const secondPath = `geography - ${source}/0002 - Maps.md`;
        const secondFile = join(folder, "Memnoter Backup", secondPath);
        const firstEdit = change === "batch"
          ? "# Maps\n\nFirst edit\n\nCapital of France? :: Paris\n"
          : "# Maps\n\nExternal edit\n";
        const secondEdit = startWithOldLayout ? "## Maps\n\nSecond edit\n" : "# Maps\n\nSecond edit\n";
        if (!mixedLayout) await writeFile(file, firstEdit);
        if (change === "batch" || startWithOldLayout) await writeFile(secondFile, secondEdit);
        const travelPath = `geography - ${source}/0002 - Travel.md`;
        if (mixedLayout) {
          assert.deepEqual(await call("write_local_backup", h1Export), []);
          await writeFile(join(folder, "Memnoter Backup", travelPath), "# Travel\n\nTravel edit\n");
        }
        enabled = false;
        const before = await editor.evaluate(el => el.editor.getJSON());
        if (change === "legacy") {
          const path = join(folder, "Memnoter Backup", ".memnoter-manifest.json");
          const manifest = JSON.parse(await readFile(path, "utf8"));
          manifest[relativePath].note_snapshot_hash = manifest[relativePath].note_revision_hash;
          delete manifest[relativePath].note_revision_hash;
          await writeFile(path, JSON.stringify(manifest));
        } else if (change === "copy") {
          await editor.evaluate(el => {
            const { state, view } = el.editor;
            view.dispatch(state.tr.insert(0, state.doc.firstChild));
          });
          const ids = await editor.evaluate(el => el.editor.getJSON().content.map(node => node.attrs?.["data-toc-id"]));
          assert.equal(ids[0], "original", "the inserted copy inherited the original ID");
          assert.notEqual(ids[1], "original", "TipTap gave the original heading a different ID");
          assert.equal(ids[2], "sibling");
        } else if (change !== "unchanged" && change !== "batch" && !startWithOldLayout) {
          const since = Y.encodeStateVector(doc);
          if (change === "delete-only") {
            fragment.get(0).removeAttribute("level");
            assert.deepEqual(Y.encodeStateVector(doc), since);
          } else {
            const original = fragment.get(0).clone();
            fragment.delete(0, 1);
            if (change === "move") fragment.push([original]);
            if (change === "replace") fragment.insert(0, [original]);
          }
          await call("add_update", { moduleId: source, bytes: Array.from(Y.encodeStateAsUpdate(doc, since)) });
          await page.reload();
          if (change === "replace" || change === "delete-only") {
            assert.deepEqual(await editor.evaluate(el => el.editor.getJSON()), before);
          }
        }
        doc.destroy();
        let reviewed, history;
        if (change === "batch") {
          await schedules(source, 1);
          const [card] = await call("due_cards", { moduleId: source, now: Number.MAX_SAFE_INTEGER });
          await grade(card);
          [reviewed] = await schedules(source, 1);
          history = log.all(reviewed.id);
          assert.equal(history.length, 1);
        }
        await page.getByRole("link", { name: "Settings", exact: true }).click();
        await page.getByRole("button", { name: "Check backup for edits", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Backup edits" });
        await dialog.getByText(mixedLayout ? travelPath : relativePath, { exact: true }).waitFor();
        const apply = dialog.getByRole("button", { name: `Apply ${relativePath}`, exact: true });
        if (change === "unchanged") {
          await apply.click();
          await editor.getByText("External edit", { exact: true }).waitFor();
          assert.deepEqual(await editor.evaluate(el => el.editor.getJSON().content.map(node =>
            node.attrs?.["data-toc-id"] ?? node.content?.[0]?.text
          ).filter(Boolean)), ["original", "External edit", "sibling"]);
        } else if (startWithOldLayout) {
          await dialog.getByText(secondPath, { exact: true }).waitFor();
          const applyBoth = dialog.getByRole("button", { name: "Apply all 2 files for Geography", exact: true });
          assert.equal(await applyBoth.count(), 1, "both original sections should still be applicable");
          await applyBoth.click();
          const alert = dialog.getByRole("alert");
          const lastEdit = editor.getByText(mixedLayout ? "Travel edit" : "Second edit", { exact: true });
          await lastEdit.or(alert).first().waitFor();
          assert.equal(await alert.count() ? await alert.textContent() : null, null);
          await dialog.waitFor({ state: "hidden" });
          assert.deepEqual(await editor.evaluate(el => el.editor.getJSON().content.map(node =>
            node.content?.[0]?.text
          ).filter(Boolean)), mixedLayout
            ? ["Maps", "Maps", "Second edit", "Travel", "Travel edit"]
            : ["Maps", "External edit", "Maps", "Second edit"]);
          assert.deepEqual(await call("read_local_backup_edits", { folder }), []);
          if (mixedLayout) {
            await assert.rejects(readFile(secondFile), { code: "ENOENT" });
            assert.equal(await readFile(join(folder, "Memnoter Backup", travelPath), "utf8"), "# Travel\n\nTravel edit\n");
          } else {
            assert.equal(await readFile(file, "utf8"), "# Maps\n\nExternal edit\n\n## Maps\n\nSecond edit\n");
          }
          return;
        } else if (change === "batch") {
          await dialog.getByText(secondPath, { exact: true }).waitFor();
          await dialog.getByRole("button", { name: `Reset backup ${secondPath}`, exact: true }).waitFor();
          await dialog.getByRole("button", { name: "Apply all 2 files for Geography", exact: true }).click();
          const first = editor.getByText("First edit", { exact: true });
          const second = editor.getByText("Second edit", { exact: true });
          await dialog.waitFor({ state: "hidden" });
          await first.waitFor();
          await second.waitFor();
          const cardId = () => editor.evaluate(el => el.editor.getJSON().content.find(node => node.attrs?.cardId)?.attrs.cardId);
          assert.equal(await cardId(), reviewed.id);
          await page.getByRole("button", { name: "Undo", exact: true }).click();
          await first.waitFor({ state: "detached" });
          await second.waitFor({ state: "detached" });
          await page.getByRole("button", { name: "Redo", exact: true }).click();
          await first.waitFor();
          await second.waitFor();
          assert.equal(await cardId(), reviewed.id);
          assert.deepEqual((await schedules(source, 1))[0], reviewed);
          assert.deepEqual(log.all(reviewed.id), history);
          assert.equal(await readFile(secondFile, "utf8"), secondEdit);
        } else {
          assert.equal(await apply.count(), 0, "the unverified note must not receive the split-file edit");
          await dialog.getByRole("button", { name: `Reset backup ${relativePath}`, exact: true }).waitFor();
        }
        assert.equal(await readFile(file, "utf8"), firstEdit);
      }, async (command, args, call) => {
        if (command === "local_backup_settings") return { folder, enabled, splitByHeading: true };
        if (command === "local_backup_image_types") return {};
        if (command === "write_local_backup" && startWithOldLayout) {
          if (mixedLayout) h1Export = structuredClone(args);
          const note = Object.values(args.snapshot.modules).find(note => note.name === "Geography");
          note.sections = [
            { filename: "0001 - Maps.md", markdown: "# Maps\n", section: 1, heading_id: "original" },
            { filename: "0002 - Maps.md", markdown: "## Maps\n", section: 2, heading_id: "sibling" },
          ];
          if (mixedLayout) {
            note.sections.push({ filename: "0003 - Travel.md", markdown: "# Travel\n", section: 3, heading_id: "travel" });
          }
        }
        const result = await call(command, args);
        if (command === "write_local_backup") finishExport();
        return result;
      }, { mac: true });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
}
