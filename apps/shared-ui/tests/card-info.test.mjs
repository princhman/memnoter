import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);

test("card popup omits empty headings and new badges while retaining answers and other states", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: `${root}/vite.config.ts`, server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/editor.html`);
    for (const [answer, state, expected] of [
      [null, 0, "Due now"], ["Forward", 0, "ForwardDue now"], ["Reverse", 0, "ReverseDue now"],
      ["Paris", 2, "ParisReviewDue now"], [null, 1, "LearningDue now"],
      [null, 3, "RelearningDue now"], [null, null, "UnsavedNot saved yet"],
    ]) {
      await page.evaluate(async ({ answer, state }) => {
        const { cardInfo } = await import("/src/lib/flashcards.ts");
        const schedule = state === null ? undefined : { id: "card", state, dueAt: 10, createdAt: 0, lastReviewAt: null };
        document.body.replaceChildren(cardInfo([{ answer, schedule }], true, 20, null));
      }, { answer, state });
      const details = page.getByRole("group", { name: "Card details" });
      await details.focus();
      assert.ok((await details.getByRole("tooltip").textContent()).startsWith(expected));
      assert.equal(await details.getByText("New", { exact: true }).count(), 0);
    }
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("the desktop card flag palette stays inside the note pane", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 800, height: 650 } });
    try {
      await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/editor.html`);
      await page.evaluate(async () => {
        const { cardSnapshot } = await import("/src/lib/cards.ts");
        const container = document.getElementById("editor");
        container.classList.add("app-scroll-container");
        Object.assign(container.style, { position: "fixed", top: "0", left: "40px", padding: "270px 20px 0 40px", overflow: "auto" });
        const editor = window.editor;
        editor.commands.setContent("<p>Capital of France :: Paris</p>");
        const [{ id }] = cardSnapshot(editor.state.doc);
        editor.commands.setCardSchedules([{ id, state: 0, dueAt: 0, createdAt: 0, lastReviewAt: null }], Date.now(),
          (_ids, edits) => { window.flagEdits = edits; });
        const anchor = document.querySelector(".card-info").getBoundingClientRect();
        container.style.height = `${anchor.bottom + 97}px`;
      });
      const geometry = () => page.evaluate(() => ({
        dot: document.querySelector(".card-info").getBoundingClientRect().toJSON(),
        text: document.querySelector(".card-block").getBoundingClientRect().toJSON(),
        scroll: document.getElementById("editor").scrollTop,
      }));
      const original = await geometry();
      await page.locator(".card-info").hover();
      await page.getByRole("button", { name: "Flag", exact: true }).click();
      const popup = page.locator(".card-info-popup");
      assert.ok(await popup.evaluate(node => node.getBoundingClientRect().bottom <= document.getElementById("editor").getBoundingClientRect().bottom));
      assert.deepEqual(await geometry(), original);
      await page.getByRole("button", { name: "Purple flag", exact: true }).click();
      assert.deepEqual(await page.evaluate(() => window.flagEdits), [{ field: "flag", value: 7 }]);
    } finally { await page.close(); }
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("a foldable block becomes one cloze note and stays one when folded, and a formula becomes a cloze", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: `${root}/vite.config.ts`, server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/cloze-notes.html`);
    const note = () => page.evaluate(() => window.editor.state.doc.firstChild.attrs.clozeNote);
    await page.locator(".foldable-block").hover();
    await page.getByRole("button", { name: "Make one note" }).click();
    const id = await note();
    assert.ok(id);
    assert.equal(await page.getByRole("button", { name: "Make one note" }).count(), 0);
    await page.locator(".foldable-block-toggle").click();
    assert.equal(await page.evaluate(() => window.editor.state.doc.firstChild.attrs.open), false);
    assert.equal(await note(), id, "folding keeps the note");
    // A formula offers to become a cloze while it is edited.
    await page.locator(".foldable-block-toggle").click();
    await page.locator(".math-block-widget").click();
    await page.getByRole("button", { name: "Cloze", exact: true }).click();
    const formula = () => page.evaluate(() => window.editor.state.doc.firstChild.lastChild.lastChild.attrs.cloze);
    assert.equal(await formula(), true);
    await page.getByRole("button", { name: "Remove cloze" }).click();
    assert.equal(await formula(), false);
  } finally {
    await browser?.close();
    await server.close();
  }
});

test("a formula cloze shows its card dot, and a foldable block wrapped around a cloze offers to become a note", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const server = await createServer({ root, configFile: `${root}/vite.config.ts`, server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/cloze-notes.html`);
    await page.evaluate(() => window.editor.commands.setContent([
      { type: "paragraph", content: [{ type: "text", text: "Step {{one}}" }] },
      { type: "paragraph", content: [{ type: "text", text: "Plain" }] },
      { type: "mathBlock", attrs: { cloze: true }, content: [{ type: "text", text: "a + b" }] },
    ]));
    assert.equal(await page.locator(".math-card-info .card-info").count(), 1);
    // Editing the block before it keeps the formula's dot.
    await page.evaluate(() => window.editor.chain().setTextSelection(16).insertContent("x").run());
    assert.equal(await page.evaluate(() => window.editor.state.doc.child(1).textContent), "Pxlain");
    assert.equal(await page.locator(".math-card-info .card-info").count(), 1);
    assert.equal(await page.locator(".cloze-note-make").count(), 0);
    await page.evaluate(() => window.editor.chain().setTextSelection(2).setDetails().run());
    assert.equal(await page.locator(".foldable-block .cloze-note-make").count(), 1);
  } finally {
    await browser?.close();
    await server.close();
  }
});
