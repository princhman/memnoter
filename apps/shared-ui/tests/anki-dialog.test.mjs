import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);
let server, browser, child;
const pending = [];
const schedule = { guid: "guid", tags: ["med::heart", "leech"], flag: 4, ord: 0, kind: "review", suspended: false, intervalDays: 3, ease: 2.5, reps: 2, lapses: 0, due: 1800000000000, reviews: [{ time: 1700000000000, rating: 3 }, { time: 1700086400000, rating: 4 }] };
const pkg = { decks: [{ id: 1, name: "Course", cardCount: 0 }, { id: 2, name: "Course::A", cardCount: 1 }, { id: 3, name: "Course::B", cardCount: 1 }],
  media: [], warnings: [], items: [2, 3].map(deckId => ({ noteId: deckId, deckId, notetype: "Basic", kind: "basic", front: "Q", back: "A", extra: "", reversed: false, cards: [{ ...schedule, guid: `guid-${deckId}` }] })) };
const session = { sourceId: "test-source", fileName: "test.apkg", package: pkg };
before(async () => {
  const workspace = fileURLToPath(new URL("../../..", import.meta.url));
  execFileSync("cargo", ["build", "-p", "memnoter-core", "--example", "command-harness"], { cwd: workspace, stdio: "pipe" });
  child = spawn(`${workspace}/target/debug/examples/command-harness`, [], { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: child.stdout }).on("line", line => pending.shift()(JSON.parse(line)));
  const root = fileURLToPath(new URL("..", import.meta.url));
  server = await createServer({ root, server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
});
after(async () => {
  await browser?.close(); await server?.close();
  if (child) { child.stdin.end(); await new Promise(resolve => child.on("exit", resolve)); }
});
async function open(failAt = 0, pickedSession = session, mediaProbe = false) {
  let imports = 0;
  const page = await browser.newPage({ viewport: { width: 500, height: 750 } });
  await page.exposeFunction("rustCall", async (command, args = {}) => {
    if (command === "import_card_module" && ++imports === failAt) throw new Error("Disk write failed");
    const result = await new Promise(resolve => { pending.push(resolve); child.stdin.write(JSON.stringify({ command, args }) + "\n"); });
    if (result.error) throw new Error(result.error.message ?? result.error);
    return result.value;
  });
  await page.exposeFunction("pickAnki", () => pickedSession);
  await page.addInitScript(mediaProbe => {
    window.closedSessions = [];
    window.mediaCalls = [];
    window.installTestBridge({ tauri: { invoke: (command, args, options) => {
      if (mediaProbe && command === "read_anki_media") {
        if (window.mediaCalls.includes("read:16") && !window.mediaCalls.includes("stage:16")) {
          throw new Error("Tried to read the next attachment batch before staging the first");
        }
        const { names } = args;
        window.mediaCalls.push(`read:${names.length}`);
        const packed = new Uint8Array(names.length * 5);
        names.forEach((_, i) => { packed[i * 5] = 1; packed[i * 5 + 4] = 255; });
        return Promise.resolve(packed.buffer);
      }
      if (mediaProbe && command === "begin_anki_media") return Promise.resolve("staging-id");
      if (mediaProbe && (command === "stage_anki_media" || command === "import_anki_module")) {
        if (options.headers["x-memnoter-anki-staging"] !== "staging-id") throw new Error("Missing staging ID");
        const view = new DataView(args.buffer, args.byteOffset, args.byteLength);
        const length = view.getUint32(0, true);
        const header = JSON.parse(new TextDecoder().decode(args.subarray(4, 4 + length)));
        if (command === "stage_anki_media") {
          if (args.length !== 4 + length + header.length || !args.subarray(4 + length).every(byte => byte === 255)) {
            throw new Error("Unexpected attachment bytes");
          }
          window.mediaCalls.push(`stage:${header.length}`);
          return Promise.resolve();
        }
        window.mediaCalls.push("commit");
        if (window.waitForMediaIndex) {
          window.waitForMediaIndex = false;
          throw new Error("Waiting for synced notes to be indexed.");
        }
        if (window.rejectMediaCommit) throw new Error("Disk write failed");
        return window.rustCall("create_module", { name: header.name });
      }
      if (mediaProbe && command === "discard_anki_media") {
        window.mediaCalls.push("discard");
        return Promise.resolve();
      }
      if (command === "pick_anki_package") return window.pickAnki();
      if (command === "open_anki_bytes") {
        const view = new DataView(args);
        const name = new TextDecoder().decode(new Uint8Array(args, 4, view.getUint32(0, true)));
        if (name === "placeholder.colpkg") return Promise.reject(new Error("This package contains only Anki's update message. Export it again."));
        return window.pickAnki().then(session => ({ ...session, fileName: name }));
      }
      if (command === "close_anki_package") { window.closedSessions.push(args.sourceId); return Promise.resolve(); }
      return window.rustCall(command, args);
    } } });
  }, mediaProbe);
  await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/anki-dialog.html`);
  await page.getByRole("button", { name: "Import Anki", exact: true }).click();
  await page.getByRole("button", { name: /Anki package/ }).click();
  await page.getByRole("heading", { name: "Choose decks" }).waitFor();
  return page;
}
test("deck roles, name validation, cancellation and session release save nothing before Import", async () => {
  const page = await open();
  try {
    assert.equal(await page.getByRole("combobox", { name: "Role for Course::A", exact: true }).inputValue(), "module");
    // Each deck is one row: its name, card count and role share a line, and a deck with
    // subdecks folds them away.
    const row = page.getByText("A", { exact: true });
    assert.equal(await row.count(), 1);
    const [rowBox, roleBox] = await Promise.all([row.boundingBox(), page.getByRole("combobox", { name: "Role for Course::A", exact: true }).boundingBox()]);
    assert.ok(Math.abs((rowBox.y + rowBox.height / 2) - (roleBox.y + roleBox.height / 2)) < 4, "name and role are on one line");
    await page.getByRole("button", { name: "Collapse Course", exact: true }).click();
    assert.equal(await page.getByRole("combobox", { name: "Role for Course::A", exact: true }).count(), 0);
    await page.getByRole("button", { name: "Expand Course", exact: true }).click();
    await page.getByRole("combobox", { name: "Role for Course::A", exact: true }).waitFor();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    const names = page.getByRole("textbox", { name: "Module name", exact: true });
    await names.nth(0).fill("");
    assert.equal(await page.getByRole("button", { name: "Next", exact: true }).isDisabled(), true);
    await names.nth(0).fill("B");
    assert.equal(await page.getByRole("button", { name: "Next", exact: true }).isDisabled(), true);
    assert.deepEqual(await page.evaluate(() => call("modules")), []);
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.waitForFunction(() => window.closedSessions.length === 1);
    assert.deepEqual(await page.evaluate(() => call("modules")), []);
  } finally { await page.close(); }
});
test("a failed first module leaves study settings untouched", async () => {
  const page = await open(1);
  try {
    const before = await page.evaluate(() => call("study_options"));
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Import 2 cards", exact: true }).click();
    await page.getByText("Disk write failed").waitFor();
    assert.deepEqual(await page.evaluate(() => call("modules")), []);
    assert.deepEqual(await page.evaluate(() => call("study_options")), before);
  } finally { await page.close(); }
});
test("real commit creates modules, reuses sidebar folder, imports review history and suffixes names", async () => {
  const page = await open();
  try {
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("button", { name: "Import 2 cards", exact: true }).click();
    await page.getByText("Imported 2 modules and 2 cards.", { exact: true }).waitFor();
    await page.getByRole("heading", { name: "Import complete" }).waitFor();
    assert.match(await page.getByRole("dialog").innerText(), /2 tagged cards, 2 flagged cards, 2 schedules and 4 reviews/);
    const stored = await page.evaluate(async () => {
      const modules = await call("modules");
      const cards = await call("due_cards", { moduleId: null, now: 2000000000000, createdBefore: null });
      return { modules, cards, sidebar: await call("sidebar_items") };
    });
    assert.equal(stored.modules.length, 2);
    assert.equal(stored.cards.length, 2);
    assert.ok(stored.cards.every(c => c.reps === 2 && c.lastReviewAt === 1700086400000 && c.fsrsModel === "fsrs-7"));
    const folders = stored.sidebar.filter(i => i.name !== null);
    assert.equal(folders.length, 1);
    assert.equal(folders[0].name, "Course");
    assert.ok(stored.sidebar.filter(i => i.name === null).every(i => i.folder_id === folders[0].id));
    const options = await page.evaluate(() => call("study_options"));
    assert.deepEqual([options.global.newPerDay, options.global.reviewsPerDay, options.global.dayStartHour, options.global.wholeDayAtOnce, options.global.burySiblings], [20, 200, 4, true, true]);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Import Anki", exact: true }).click();
    await page.getByRole("button", { name: /Anki package/ }).click();
    await page.getByText("There are no new cards in the selected decks.").waitFor();
    assert.equal(await page.getByRole("checkbox", { name: /Skip cards already here/ }).isChecked(), true);
    assert.equal(await page.getByRole("button", { name: "Next", exact: true }).isDisabled(), true);
    const names = await page.evaluate(async session => {
      const plan = prepareAnkiImport(session.package, defaultSelection(session.package.decks));
      const result = await importAnki(session, plan, () => {}, { skipExisting: false });
      return result.modules.map(m => m.name);
    }, session);
    assert.deepEqual(names, ["A 2", "B 2"]);
  } finally { await page.close(); }
});

test("the success toast uses singular wording for one module and one card", async () => {
  const page = await open();
  try {
    await page.getByRole("combobox", { name: "Role for Course::B", exact: true }).selectOption("skip");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("heading", { name: "A (1 card)", exact: true }).waitFor();
    await page.getByText("1 module, 1 card, 0 images and 0 warnings.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByText("A in Course: 1 card", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await page.getByText("Imported 1 module and 1 card.", { exact: true }).waitFor();
  } finally { await page.close(); }
});

test("canvas preserves text labels, leaves unlabelled bytes untouched and warns if drawing is unavailable", async () => {
  const page = await open();
  try {
    const result = await page.evaluate(async () => {
      const { bakeAnkiLabels } = await import("/src/lib/anki-labels.ts");
      const canvas = document.createElement("canvas");
      canvas.width = 200; canvas.height = 100;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 200, 100);
      const blob = await new Promise(resolve => canvas.toBlob(resolve));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const warnings = [];
      const labels = [{ text: "LABEL", x: .1, y: .5, size: .3, color: "#ff0000" }];
      const plain = await bakeAnkiLabels(bytes, "image/png", [], w => warnings.push(w));
      const labelled = await bakeAnkiLabels(bytes, "image/png", labels, w => warnings.push(w));
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(labelled.bytes)]));
      ctx.drawImage(bitmap, 0, 0); bitmap.close();
      const pixels = ctx.getImageData(0, 0, 200, 100).data;
      let red = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 200 && pixels[i+1] < 100 && pixels[i+2] < 100) red++;
      const original = window.createImageBitmap;
      window.createImageBitmap = undefined;
      let fallback;
      try { fallback = await bakeAnkiLabels(bytes, "image/png", labels, w => warnings.push(w)); } finally { window.createImageBitmap = original; }
      return { unchanged: plain.bytes === bytes, red, warnings, fallback: JSON.stringify(fallback.bytes) === JSON.stringify(bytes) };
    });
    assert.equal(result.unchanged, true);
    assert.ok(result.red > 50);
    assert.equal(result.warnings.length, 1);
    assert.equal(result.fallback, true);
  } finally { await page.close(); }
});

test("a partial failure reports saved modules without replaying their writes", async () => {
  const partial = { ...session, package: { ...session.package, items: session.package.items.map(item => ({
    ...item, cards: item.cards.map(card => ({ ...card, guid: `partial-${card.guid}` })),
  })) } };
  const page = await open(2, partial);
  try {
    const result = await page.evaluate(async session => {
      const plan = prepareAnkiImport(session.package, defaultSelection(session.package.decks));
      plan.modules[0].name = "Partial A"; plan.modules[1].name = "Partial B";
      let error = "";
      try { await importAnki(session, plan, () => {}); } catch (e) { error = String(e); }
      const keys = plan.modules.flatMap(module => module.histories.map(({ anki }) => JSON.stringify(["anki", anki.guid, 0])));
      const existing = await call("imported_card_sources", { keys });
      const retryPlan = prepareAnkiImport(session.package, {
        ...defaultSelection(session.package.decks), skipSourceKeys: existing,
        names: { "Course::A": "Partial A", "Course::B": "Partial B" },
      });
      const before = await call("modules");
      const retried = await importAnki(session, retryPlan, () => {});
      return { error, modules: before, retried: retried.modules, existing };
    }, partial);
    assert.match(result.error, /Saved modules: Partial A/);
    assert.ok(result.modules.some(m => m.name === "Partial A"));
    assert.ok(!result.modules.some(m => m.name === "Partial B"));
    assert.deepEqual(result.retried.map(module => module.name), ["Partial B"]);
    assert.equal(result.existing.length, 1);
  } finally { await page.close(); }
});

test("split appears for selected decks over 2,000 cards and remembers the choice for this file", async () => {
  const decks = [{ id: 1, name: "constructor", cardCount: 2001 }, { id: 2, name: "toString", cardCount: 2000 }];
  const items = decks.flatMap(({ id, cardCount }) => Array.from({ length: cardCount }, (_, index) => ({
    ...pkg.items[0], noteId: id * 10000 + index, deckId: id, cards: [{ ...schedule, guid: `large-${id}-${index}` }],
  })));
  const page = await open(0, { ...session, package: { ...pkg, decks, items } });
  try {
    const split = page.getByRole("checkbox", { name: /Split large decks/ });
    const largeRole = page.getByRole("combobox", { name: "Role for constructor", exact: true });
    const smallRole = page.getByRole("combobox", { name: "Role for toString", exact: true });
    const preparing = page.getByText("Preparing decks…", { exact: true });
    await split.waitFor();
    assert.ok(await split.isChecked());
    await split.uncheck();
    await smallRole.selectOption("skip");
    await preparing.waitFor({ state: "hidden" });
    assert.ok(await split.isVisible());
    assert.equal(await split.isChecked(), false);
    await smallRole.selectOption("module");
    await largeRole.selectOption("skip");
    await preparing.waitFor({ state: "hidden" });
    assert.equal(await split.count(), 0);
    await largeRole.selectOption("module");
    await split.waitFor();
    assert.equal(await split.isChecked(), false);
    await page.getByRole("button", { name: "Next", exact: true }).click();
    const names = page.getByRole("textbox", { name: "Module name", exact: true });
    assert.deepEqual(await names.evaluateAll(inputs => inputs.map(input => input.value)), ["constructor", "toString"]);
    await names.first().fill("Renamed");
    await page.getByLabel("Folder", { exact: true }).first().fill("Course");
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByRole("listitem").filter({ hasText: "Renamed in Course" }).getByText(/^2\D?001 cards$/).waitFor();

    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.waitForFunction(() => window.closedSessions.length === 1);
    await page.getByRole("button", { name: "Import Anki", exact: true }).click();
    await page.getByRole("button", { name: /Anki package/ }).click();
    await split.waitFor();
    assert.ok(await split.isChecked());
  } finally { await page.close(); }
});

test("a dropped collection opens the shared dialog and a placeholder gives a recovery message", async () => {
  const page = await open();
  try {
    await page.getByRole("button", { name: "Close", exact: true }).click();
    await page.waitForFunction(() => window.closedSessions.length === 1);
    const drop = name => page.evaluate(name => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["Anki data"], name));
      window.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }));
    }, name);
    await drop("placeholder.colpkg");
    await page.getByRole("alert").filter({ hasText: "Export it again." }).waitFor();
    await drop("Biology.colpkg");
    await page.getByRole("heading", { name: "Choose decks" }).waitFor();
    assert.equal(await page.getByText("Biology.colpkg", { exact: true }).isVisible(), true);
  } finally { await page.close(); }
});

test("attachments are staged between reads and discarded if the module fails", async () => {
  const names = Array.from({ length: 17 }, (_, i) => `image-${i}.png`);
  const item = { ...pkg.items[0], front: "Question " + names.map(name => `<img src="${name}">`).join(""),
    cards: [{ ...schedule, guid: "media-fixture" }] };
  const withMedia = { ...session, package: { ...pkg, items: [item], media: names } };
  const page = await open(0, withMedia, true);
  try {
    const run = () => page.evaluate(async session => {
      window.mediaCalls = [];
      const plan = prepareAnkiImport(session.package, defaultSelection(session.package.decks));
      return importAnki(session, plan, () => {});
    }, withMedia);
    await page.evaluate(() => { window.rejectMediaCommit = true; });
    await assert.rejects(run(), /Disk write failed/);
    assert.deepEqual(await page.evaluate(() => window.mediaCalls), ["read:16", "stage:16", "read:1", "stage:1", "commit", "discard"]);
    await page.evaluate(() => { window.rejectMediaCommit = false; window.waitForMediaIndex = true; });
    assert.equal((await run()).attachments, 17);
    assert.deepEqual(await page.evaluate(() => window.mediaCalls), ["read:16", "stage:16", "read:1", "stage:1", "commit", "commit"]);
  } finally { await page.close(); }
});
