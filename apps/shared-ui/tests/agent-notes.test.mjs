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
    if (command === "modules") return [{ id: "open", name: "Open" }, ...Array.from({ length: 20 }, (_, index) => ({ id: `closed-${index}`, name: "Closed" }))];
    return command.startsWith("unindexed") || [ "card_schedules", "home_activity", "sync_cards"].includes(command) ? [] : null;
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
  const saved = await page.evaluate(() => window.stored.updates.length);
  assert.equal(await edit("closed", { type: "insert", where: "end", markdown: "Kept on disk." }), "");
  assert.ok(await page.evaluate(() => window.stored.updates.length) > saved);
  assert.ok((await page.evaluate(() => window.commands)).includes("index_note"));
});

const plan = (name, args) => page.evaluate(([name, args]) => window.plan(name, args), [name, args]);
const replace = async (from, markdown) => (await plan("replace_block", { ref: block(await refs("open"), from), markdown })).kind;

test("a rewrite that loses content asks like a deletion", async () => {
  await page.evaluate(() => window.newTurn());
  assert.equal(await replace("A vector", "A vector has both a length and a direction."), "write");
  assert.equal(await replace("A vector", "Gone."), "delete", "most of the words go");
  assert.equal(await replace("Basis", "Basis is a minimal spanning set"), "delete", "a card goes");

  const long = Array.from({ length: 30 }, (_, index) => `word${index}`);
  assert.equal(await edit("open", { type: "insert", where: "end", markdown: long.join(" ") }), "");
  const shorter = long.slice(8).join(" ");
  const kinds = [];
  for (let index = 0; index < 3; index++) kinds.push(await replace("word0", shorter));
  assert.deepEqual(kinds, ["write", "write", "delete"], "small losses add up");
  await page.evaluate(() => window.newTurn());
  assert.equal(await replace("word0", shorter), "write", "a new message starts again");
});

test("deleting a list item shows the nested items that go with it", async () => {
  const blocks = await refs("open");
  const asked = await plan("delete_blocks", { refs: [blocks.find(item => item.type === "listItem" && item.text.startsWith("Parent")).ref] });
  assert.equal(asked.kind, "delete");
  assert.match(asked.removes, /Parent point[\s\S]*Nested :: detail/);
  assert.doesNotMatch(asked.removes, /Sibling/);
});

const reset = markdown => page.evaluate(markdown => window.reset(markdown), markdown);
const run = () => page.evaluate(() => window.run());
let used = 0;
const list = "Greek letters ::list\n\n- alpha\n- beta\n\n::end\n\nAfter";

for (const moduleId of ["open", "closed"]) {
  // Saved edits are remembered by module, so each closed case is its own module.
  let id = moduleId;
  const fresh = async markdown => {
    if (moduleId === "closed") id = `closed-${used++}`;
    await reset(markdown);
  };
  const ask = async (name, args) => plan(name, { moduleId: id, ...args });
  const ref = async text => block(await refs(id), text);

  test(`${moduleId} note: every edit that removes a card asks first and names it`, async () => {
    const cases = [
      [list, "replace_block", async () => ({ ref: await ref("Greek"), markdown: "Greek letters list" }), "Greek letters"],
      [list, "replace_block", async () => ({ ref: await ref("::end"), markdown: "end" }), "Greek letters"],
      [list, "insert_blocks", async () => ({ ref: await ref("Greek"), markdown: "A line in between." }), "Greek letters"],
      [list, "delete_blocks", async () => ({ refs: [await ref("::end")] }), "Greek letters"],
      ["Capital :: Paris", "replace_block", async () => ({ ref: await ref("Capital"), markdown: "Capital Paris\n\nMoon :: rock" }), "Capital"],
    ];
    for (const [note, name, args, card] of cases) {
      await page.evaluate(() => window.newTurn());
      await fresh(note);
      const asked = await ask(name, await args());
      assert.equal(asked.kind, "delete", `${name}: ${asked.ask}`);
      assert.match(asked.ask, new RegExp(`removing 1 card: “${card}”`));
      assert.equal(await run(), "", "Allow still does it");
    }
    await fresh(list);
    const harmless = await ask("insert_blocks", { markdown: "At the end." });
    assert.equal(harmless.kind, "write");
    assert.doesNotMatch(harmless.ask, /removing/);
  });

  test(`${moduleId} note: a plan gone stale is refused, not applied on the old answer`, async () => {
    await fresh("Intro\n\n- alpha\n- beta\n\n::end");
    const asked = await ask("insert_blocks", { ref: await ref("alphabeta"), where: "before", markdown: "A line." });
    assert.equal(asked.kind, "write");
    // The line above becomes the start of a list card before the insert runs.
    assert.equal(await edit(id, { type: "replace", ref: await ref("Intro"), markdown: "Intro ::list" }), "");
    const content = await json(id);
    assert.match(await run(), /changed since this was planned/);
    assert.deepEqual(await json(id), content);
  });
}

test("old words hidden in a link or a definition do not count as kept", async () => {
  const note = "alpha beta gamma delta";
  for (const markdown of ["[x](https://example.com/alpha-beta-gamma-delta)", 'x\n\n[y]: https://example.com "alpha beta gamma delta"']) {
    await page.evaluate(() => window.newTurn());
    await reset(note);
    assert.equal((await plan("replace_block", { ref: block(await refs("open"), "alpha"), markdown })).kind, "delete", markdown);
  }
});

test("an edit allowed because Undo exists is refused once the note is closed", async () => {
  await page.evaluate(() => window.newTurn());
  await reset("A vector has length and direction.");
  assert.equal((await plan("replace_block", { ref: block(await refs("open"), "A vector"), markdown: "A vector has a length and a direction." })).kind, "write");
  await page.evaluate(() => window.show(false));
  assert.match(await run(), /changed since this was planned/);
});

for (const moduleId of ["open", "closed"]) {
  test(`${moduleId} note: rewriting a numbered section's heading keeps it numbered`, async () => {
    await page.evaluate(() => { window.newTurn(); window.show(true); window.reset("# Top\n\n## Series\n\n### Threads", true); });
    const heading = async () => (await json(moduleId)).content[1];
    // Its words, its level, and a paragraph added after it.
    for (const [from, markdown, level] of [["Series", "Lecture series", 2], ["Lecture", "# Lecture series", 1], ["Lecture", "# Series A\n\nWeeks 1 to 4.", 1]]) {
      assert.equal(await edit(moduleId, { type: "replace", ref: block(await refs(moduleId), from), markdown }), "");
      const { attrs } = await heading();
      assert.deepEqual([attrs.level, attrs.numberSection], [level, true], markdown);
    }
    assert.equal(await edit(moduleId, { type: "insert", ref: block(await refs(moduleId), "Series A"), where: "before", markdown: "# Before" }), "");
    assert.deepEqual((await json(moduleId)).content.filter(node => node.attrs?.numberSection).map(node => node.content[0].text), ["Series A"]);
  });
}
