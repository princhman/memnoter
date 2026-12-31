import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);

test("numbering renders hierarchical chapter labels without changing persisted text", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    const before = await page.evaluate(() => {
      editor.commands.setContent([1, 3, 3, 2, 1].map(level => `<h${level}>Title</h${level}>`).join(""));
      return editor.getJSON();
    });
    assert.equal(await page.locator(".heading-number").count(), 0);
    await page.evaluate(async () => {
      const { headingNumberingKey } = await import("/src/lib/heading-numbering.ts");
      editor.view.dispatch(editor.state.tr.setMeta(headingNumberingKey, true));
    });
    assert.deepEqual(await page.locator(".heading-number").allTextContents(), ["1\u00a0", "1.1\u00a0", "1.1.1\u00a0", "1.2\u00a0", "2\u00a0"]);
    assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
    await page.evaluate(async () => {
      const { headingNumberingKey } = await import("/src/lib/heading-numbering.ts");
      editor.view.dispatch(editor.state.tr.setMeta(headingNumberingKey, false));
    });
    assert.equal(await page.locator(".heading-number").count(), 0);
  } finally { await browser?.close(); await server.close(); }
});

test("numbered sections restart, follow their heading and are saved only while on", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    await page.evaluate(async () => {
      const numbering = await import("/src/lib/heading-numbering.ts");
      // Each edit under test is its own undo step.
      window.step = () => editor.state.plugins.find(plugin => plugin.key.startsWith("y-undo")).getState(editor.state).undoManager.stopCapturing();
      const { figureNumbers } = await import("/src/lib/figure-numbering.ts");
      window.numbering = numbering;
      window.posOf = title => {
        let found;
        editor.state.doc.forEach((node, pos) => { if (node.type.name === "heading" && node.textContent === title) found ??= pos; });
        return found;
      };
      window.flip = title => editor.view.dispatch(numbering.sectionNumberingSwitch(editor.state, posOf(title)).transaction());
      window.numbers = (wholeNote = false) => {
        const map = numbering.headingNumbers(editor.state.doc, wholeNote);
        const rows = [];
        editor.state.doc.forEach((node, pos) => { if (node.type.name === "heading") rows.push(`${map.get(pos) ?? "-"} ${node.textContent}`); });
        return rows;
      };
      window.figures = () => [...figureNumbers(editor.state.doc, false).values()];
      editor.commands.setContent('<h1>A</h1><h2>a1</h2><img src="x" data-caption="one"><h3>deep</h3><h2>a2</h2><h1>B</h1><h2>b1</h2><h2>b2</h2><h1>Other</h1><h2>o1</h2>');
    });
    const numbers = () => page.evaluate(() => window.numbers());
    const rendered = () => page.locator(".heading-number").allTextContents().then(all => all.map(text => text.trim()));
    const attributes = () => page.evaluate(() => JSON.stringify(editor.getJSON()).match(/"numberSection":true/g)?.length ?? 0);
    const plain = await numbers();
    assert.ok(plain.every(row => row.startsWith("- ")));
    await page.evaluate(() => flip("A"));
    const first = ["- A", "1 a1", "1.1 deep", "2 a2", "- B", "- b1", "- b2", "- Other", "- o1"];
    assert.deepEqual(await numbers(), first);
    assert.deepEqual(await rendered(), ["1", "1.1", "2"]);
    await page.evaluate(() => flip("B"));
    assert.deepEqual((await numbers()).slice(4, 7), ["- B", "1 b1", "2 b2"]);
    // Whole-note numbering ignores the sections, and offers no switch.
    assert.deepEqual(await page.evaluate(() => window.numbers(true)),
      ["1 A", "1.1 a1", "1.1.1 deep", "1.2 a2", "2 B", "2.1 b1", "2.2 b2", "3 Other", "3.1 o1"]);

    // A section inside a numbered one starts again; the outer one carries on.
    await page.evaluate(() => flip("a1"));
    assert.deepEqual((await numbers()).slice(0, 4), ["- A", "1 a1", "1 deep", "2 a2"]);
    await page.evaluate(() => flip("a1"));

    await page.evaluate(() => step());
    // Level changes keep the choice.
    await page.evaluate(() => editor.chain().setTextSelection(posOf("B") + 1).setHeading({ level: 2 }).run());
    assert.equal(await attributes(), 2);
    await page.evaluate(() => editor.commands.undo());

    // Splitting keeps it on the half that holds what follows.
    for (const offset of [0, 1]) {
      await page.evaluate(() => step());
      await page.evaluate(offset => editor.chain().setTextSelection(posOf("B") + 1 + offset).splitBlock().run(), offset);
      assert.equal(await attributes(), 2);
      assert.deepEqual((await numbers()).slice(-4), ["1 b1", "2 b2", "- Other", "- o1"]);
      await page.evaluate(() => editor.commands.undo());
    }
    assert.deepEqual((await numbers()).slice(4, 7), ["- B", "1 b1", "2 b2"]);

    await page.evaluate(() => step());
    // A copied section keeps its choice; so does a moved one.
    await page.evaluate(() => {
      const from = posOf("B"), to = posOf("Other");
      const { dom } = editor.view.serializeForClipboard(editor.state.doc.slice(from, to));
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      editor.commands.splitBlock();
      editor.view.pasteHTML(dom.innerHTML);
    });
    assert.equal(await attributes(), 3);
    assert.deepEqual((await numbers()).slice(-3), ["- B", "1 b1", "2 b2"]);
    await page.evaluate(() => editor.commands.undo());

    await page.evaluate(() => step());
    // Deleting the section heading removes its numbers, and undo restores them.
    await page.evaluate(() => editor.commands.deleteRange({ from: posOf("A"), to: posOf("a1") }));
    assert.deepEqual((await numbers()).slice(0, 3), ["- a1", "- deep", "- a2"]);
    await page.evaluate(() => editor.commands.undo());
    assert.deepEqual((await numbers()).slice(0, 4), first.slice(0, 4));
    assert.deepEqual(await page.evaluate(() => window.figures()), ["1.1"]);

    // Switched off, nothing is left behind for older builds to trip on.
    await page.evaluate(() => { flip("A"); flip("B"); });
    assert.deepEqual(await numbers(), plain);
    assert.equal(await attributes(), 0);
    assert.deepEqual(await page.evaluate(() => window.figures()), ["1"]);
  } finally { await browser?.close(); await server.close(); }
});
