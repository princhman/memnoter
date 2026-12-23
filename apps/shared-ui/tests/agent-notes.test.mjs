// The agent's note edits must never lose what it did not mean to change.
import { browserHarness } from "./support/browser.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);
const root = fileURLToPath(new URL("..", import.meta.url));
let server, browser, page;

before(async () => {
  server = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
  page = await browser.newPage();
  page.on("pageerror", error => console.error(error));
  await page.addInitScript(() => window.installTestBridge({ tauri: { invoke: async (command, args) => {
    (window.commands ??= []).push(command);
    if (command === "get_content") return { state: Uint8Array.from(window.stored.state), updates: window.stored.updates.map(({ id, bytes }) => ({ id, bytes: Uint8Array.from(bytes) })), files: [] };
    if (command === "add_update") {
      const id = window.stored.updates.length + 1;
      window.stored.updates.push({ id, bytes: args.bytes });
      return { id, bytes: args.bytes };
    }
    return command.startsWith("unindexed") || ["modules", "card_schedules", "home_activity", "sync_cards"].includes(command) ? [] : null;
  } } }));
  await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/agent-notes.html`);
  await page.waitForFunction(() => window.ready);
});

after(async () => {
  await browser?.close();
  await server?.close();
});

const refs = moduleId => page.evaluate(id => window.refs(id), moduleId);
const json = moduleId => page.evaluate(id => window.json(id), moduleId);
const edit = (moduleId, operation) => page.evaluate(([id, op]) => window.edit(id, op).then(() => "", error => error.message), [moduleId, operation]);
const block = (blocks, text) => blocks.find(block => block.text.startsWith(text)).ref;

for (const moduleId of ["open", "closed"]) {
  test(`${moduleId} note: edits keep images and card ids, and refuse stale blocks`, async () => {
    const before = await json(moduleId);
    const card = before.content.find(node => node.content?.[0]?.text.startsWith("Basis"));
    assert.ok(card.attrs.cardId);
    let blocks = await refs(moduleId);
    assert.equal(await edit(moduleId, { type: "insert", ref: block(blocks, "Vectors"), where: "after", markdown: "A short summary." }), "");
    // References to other blocks survive an insert before them.
    const stale = block(blocks, "Basis");
    assert.equal(await edit(moduleId, { type: "replace", ref: stale, markdown: "Basis :: A minimal spanning set" }), "");
    assert.match(await edit(moduleId, { type: "replace", ref: stale, markdown: "Gone" }), /changed since/);
    const after = await json(moduleId);
    assert.equal(after.content[1].content[0].text, "A short summary.");
    const changed = after.content.find(node => node.content?.[0]?.text.startsWith("Basis"));
    assert.equal(changed.content[0].text, "Basis :: A minimal spanning set");
    assert.equal(changed.attrs.cardId, card.attrs.cardId);
    assert.deepEqual(after.content.filter(node => node.type === "image"), before.content.filter(node => node.type === "image"));
    blocks = await refs(moduleId);
    assert.match(await edit(moduleId, { type: "replace", ref: blocks.find(item => item.type === "image").ref, markdown: "text" }), /would lose/);
    assert.equal(await edit(moduleId, { type: "delete", refs: [block(blocks, "Last line")] }), "");
    assert.ok(!(await refs(moduleId)).some(item => item.text === "Last line"));
  });
}

test("one Undo takes back one agent edit and leaves the caret alone", async () => {
  const start = await json("open");
  const caret = await page.evaluate(() => window.editor.state.selection.from);
  await page.evaluate(() => window.editor.commands.insertContent("!"));
  const typed = await json("open");
  assert.equal(await edit("open", { type: "insert", where: "end", markdown: "Added by the agent." }), "");
  assert.equal(await page.evaluate(() => window.editor.state.selection.from), caret + 1);
  await page.evaluate(() => window.editor.commands.undo());
  assert.deepEqual(await json("open"), typed);
  assert.notDeepEqual(typed, start);
});

test("a closed note's changes are saved as updates", async () => {
  assert.ok(await page.evaluate(() => window.stored.updates.length >= 3));
  assert.ok((await page.evaluate(() => window.commands)).includes("index_note"));
});
