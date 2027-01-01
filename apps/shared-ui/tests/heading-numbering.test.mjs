import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";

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
      window.flip = title => numbering.sectionNumberingSwitch(editor.state, posOf(title)).run(editor.view);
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

// The app's own note page, opened on its Contents list and saving across reloads.
async function openNote(server, page, headings) {
    const doc = new Y.Doc();
    for (const [level, text, id, numberSection] of headings) {
      const node = new Y.XmlElement("heading");
      node.setAttribute("level", level); node.setAttribute("data-toc-id", id);
      if (numberSection) node.setAttribute("numberSection", true);
      node.insert(0, [new Y.XmlText(text)]);
      doc.getXmlFragment("default").push([node]);
    }
    await page.addInitScript(source => {
      for (const [key, value] of [["sidebarSections", "true"], ["openNotesAsOutline", "true"], ["sidebarHeadingDepth", "all"]]) localStorage.setItem(`app-preference:${key}`, value);
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        const updates = JSON.parse(localStorage.getItem("updates") ?? "[]");
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Systems", heading_numbering: false }];
        if (command === "get_content") return { state: source, updates, files: [] };
        if (command === "add_update") {
          const update = { id: updates.length + 1, bytes: Array.from(args.bytes) };
          localStorage.setItem("updates", JSON.stringify([...updates, update]));
          return update;
        }
        return command === "check_spelling" ? null : [];
      } } });
    }, Array.from(Y.encodeStateAsUpdate(doc)));
    doc.destroy();
    await page.goto(`http://localhost:${server.httpServer.address().port}/m1`);
}

test("dragging a section keeps each section's numbering, through Undo and reopening", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await openNote(server, page, [[1, "Series A", "a", true], [2, "Threads", "a1"], [2, "Locks", "a2"],
      [1, "Series B", "b", true], [2, "Pipelines", "b1"], [1, "Other", "c"], [2, "Reading", "c1"]]);
    const contents = page.getByRole("navigation", { name: "Contents" });
    const unfold = async () => {
      await contents.waitFor();
      const expand = page.getByRole("button", { name: "Expand sections of Systems" });
      if (await expand.count()) await expand.click();
      for (const button of [page.getByRole("button", { name: /^Expand (Series|Other)/ }), contents.getByRole("button", { name: /^Show sections/ })]) {
        while (await button.count()) await button.first().click();
      }
    };
    // Both lists, once they show `expected`.
    const shows = async expected => {
      for (const selector of ["[data-contents-section]", "[data-sidebar-section] button[title]"]) {
        await page.waitForFunction(([selector, expected]) =>
          [...document.querySelectorAll(selector)].map(element => element.title).join() === expected,
          [selector, expected.join()], { timeout: 5000 }).catch(async () => {
            assert.deepEqual(await page.locator(selector).evaluateAll(all => all.map(element => element.title)), expected);
          });
      }
    };
    const drag = async (source, target) => {
      const from = await source.boundingBox(), to = await target.boundingBox();
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 40, to.y + 3, { steps: 20 });
      await page.mouse.up();
    };
    const start = ["Series A", "1 Threads", "2 Locks", "Series B", "1 Pipelines", "Other", "Reading"];
    const moved = ["Series B", "1 Pipelines", "Series A", "1 Threads", "2 Locks", "Other", "Reading"];
    await unfold(); await shows(start);

    const row = id => contents.locator(`[data-contents-section="${id}"]`);
    await drag(row("b"), contents.locator('[data-contents-row="a"]')); await shows(moved);
    await page.getByRole("button", { name: "Undo", exact: true }).click(); await shows(start);
    const side = id => page.locator(`[data-sidebar-section="${id}"] button[title]`);
    await drag(side("b"), side("a")); await shows(moved);

    // The switch still saves on a note whose sections have been reordered.
    await contents.locator('[data-contents-row="c"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: "Number headings in this section" }).click();
    const all = [...moved.slice(0, -1), "1 Reading"];
    await shows(all);
    await page.waitForTimeout(1000);
    await page.reload(); await unfold(); await shows(all);
  } finally { await browser?.close(); await server.close(); }
});

test("Contents drags a subsection into a folded section, and switches to text", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await openNote(server, page, [[1, "First", "a"], [2, "Threads", "a1"], [2, "Locks", "a2"], [1, "Second", "b"], [2, "Pipelines", "b1"]]);
    const contents = page.getByRole("navigation", { name: "Contents" });
    const row = id => contents.locator(`[data-contents-row="${id}"]`);
    const shows = async expected => {
      const titles = () => page.locator("[data-contents-section]").evaluateAll(all => all.map(element => element.title));
      await page.waitForFunction(expected => [...document.querySelectorAll("[data-contents-section]")].map(element => element.title).join() === expected,
        expected.join(), { timeout: 5000 }).catch(async () => assert.deepEqual(await titles(), expected));
    };
    const drag = async (source, target, part) => {
      const from = await row(source).boundingBox();
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      const to = await row(target).boundingBox();
      await page.mouse.move(to.x + 40, to.y + to.height * part, { steps: 20 });
    };
    await row("a").getByRole("button", { name: /^Show sections/ }).click();

    // A subsection moves among its siblings, from the top of a row.
    await drag("a2", "a1", 0.1); await page.mouse.up();
    await shows(["First", "Locks", "Threads", "Second"]);

    // The folded chapter opens under the resting pointer; its child takes the row inside.
    await drag("a1", "b", 0.5);
    await row("b1").waitFor({ timeout: 10000 });
    const child = await row("b1").boundingBox();
    await page.mouse.move(child.x + 40, child.y + child.height / 2, { steps: 10 });
    await page.mouse.up();
    await row("b1").getByRole("button", { name: /^(Show|Hide) sections/ }).waitFor();
    if (!await row("a1").count()) await row("b1").getByRole("button", { name: /^Show sections/ }).click();
    await shows(["First", "Locks", "Second", "Pipelines", "Threads"]);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await shows(["First", "Locks", "Threads", "Second", "Pipelines"]);

    await page.getByRole("button", { name: "Show as text" }).click();
    await contents.locator("[data-contents-section]").first().waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Show as contents" }).click();
    await row("a").waitFor();
  } finally { await browser?.close(); await server.close(); }
});

test("a chapter put inside another and back out keeps its place after reopening", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    await openNote(server, page, [[1, "A", "a"], [1, "B", "b"], [1, "C", "c"]]);
    const contents = page.getByRole("navigation", { name: "Contents" });
    const row = id => contents.locator(`[data-contents-row="${id}"]`);
    const shows = expected => page.waitForFunction(expected => [...document.querySelectorAll("[data-contents-section]")].map(element => element.title).join() === expected,
      expected, { timeout: 5000 });
    const drag = async (source, target, part) => {
      const from = await row(source).boundingBox(), to = await row(target).boundingBox();
      await page.mouse.move(from.x + 40, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(to.x + 40, to.y + to.height * part, { steps: 10 });
      await page.mouse.up();
    };
    await row("a").waitFor();
    // Reordering chapters saves an order apart from the text.
    await drag("c", "a", 0.1); await shows("C,A,B");
    await drag("a", "b", 0.5); await shows("C,B,A");
    await drag("a", "c", 0.1); await shows("A,C,B");
    await page.getByRole("button", { name: "Undo", exact: true }).click(); await shows("C,B,A");
    await page.getByRole("button", { name: "Redo", exact: true }).click(); await shows("A,C,B");
    await page.waitForTimeout(1000);
    await page.reload(); await row("a").waitFor(); await shows("A,C,B");
  } finally { await browser?.close(); await server.close(); }
});

test("the Contents menu follows the switch for a section with nothing inside", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/contents-menu.html`);
    const actions = page.getByRole("button", { name: "Actions for Empty" });
    const row = page.locator('[data-contents-row="a"]');
    for (const open of [() => actions.click(), () => row.click({ button: "right" })]) {
      for (const [name, other] of [["Number headings in this section", "Stop numbering this section"],
        ["Stop numbering this section", "Number headings in this section"]]) {
        await open();
        const item = page.getByRole("menuitem", { name, exact: true });
        await item.waitFor({ timeout: 5000 });
        assert.equal(await page.getByRole("menuitem", { name: other, exact: true }).count(), 0);
        await item.click();
        await item.waitFor({ state: "hidden" });
      }
    }
  } finally { await browser?.close(); await server.close(); }
});

test("only a real split moves a section's numbering", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    await page.evaluate(() => {
      window.step = () => editor.state.plugins.find(plugin => plugin.key.startsWith("y-undo")).getState(editor.state).undoManager.stopCapturing();
      // "[x]" is a heading with numbering on.
      window.rows = () => editor.state.doc.content.content.filter(node => node.type.name === "heading" || node.textContent)
        .map(node => node.type.name === "heading" ? `${node.attrs.level} ${node.attrs.numberSection ? `[${node.textContent}]` : node.textContent}` : node.textContent);
      // Select from `from` to `to` characters into the nth block.
      window.select = (index, from, to = from) => {
        let pos = 0;
        for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
        editor.chain().focus().setTextSelection({ from: pos + 1 + from, to: pos + 1 + to }).run();
      };
    });
    const rows = () => page.evaluate(() => window.rows());
    const press = async key => { await page.keyboard.press(key); };
    const type = text => page.keyboard.type(text);
    // Starts from "Part" directly above "Ch", edits, and returns the headings.
    const edit = async (index, from, to, run, part = "Part", chapter = "Ch") => {
      await page.evaluate(([part, chapter]) => {
        editor.commands.setContent(`<h1 data-number-section="true">${part}</h1><h2 data-number-section="true">${chapter}</h2><p>body</p>`);
        step();
      }, [part, chapter]);
      await page.evaluate(([index, from, to]) => window.select(index, from, to), [index, from, to]);
      await run();
      return rows();
    };
    const untouched = ["1 [Part]", "2 [Ch]", "body"];

    // Editing a title is never a split, whatever its text adds up to.
    assert.deepEqual(await edit(1, 0, 2, async () => { await press("Backspace"); await type("New"); }), ["1 [Part]", "2 [New]", "body"]);
    assert.deepEqual(await edit(1, 0, 2, () => type("Retyped")), ["1 [Part]", "2 [Retyped]", "body"]);
    assert.deepEqual(await edit(0, 0, 4, async () => { await press("Backspace"); await type("New"); }), ["1 [New]", "2 [Ch]", "body"]);
    // Shortening a title by the very letter the next one is called.
    assert.deepEqual(await edit(0, 3, 4, () => press("Backspace"), "Part", "t"), ["1 [Par]", "2 [t]", "body"]);
    assert.deepEqual(await edit(0, 0, 4, () => page.evaluate(() => editor.view.pasteHTML(
      '<h1 data-number-section="true">One</h1><h1 data-number-section="true">Two</h1>'))), ["1 [One]", "1 [Two]", "1 [Ch]", "body"]);

    // Splitting leaves it on the half that holds what follows.
    // At the start, the new line above is plain text.
    assert.deepEqual(await edit(0, 0, 0, () => press("Enter")), untouched);
    assert.deepEqual(await edit(0, 2, 2, () => press("Enter")), ["1 Pa", "1 [rt]", "2 [Ch]", "body"]);
    assert.deepEqual(await edit(0, 1, 3, () => press("Enter")), ["1 P", "1 [t]", "2 [Ch]", "body"], "splitting over a selection");
    assert.deepEqual(await edit(1, 1, 1, () => press("Enter")), ["1 [Part]", "2 C", "2 [h]", "body"]);
    assert.deepEqual(await edit(0, 4, 4, () => press("Enter")), untouched);

    // Undo and redo restore exactly what was there.
    await edit(0, 2, 2, () => press("Enter"));
    await page.evaluate(() => editor.commands.undo());
    assert.deepEqual(await rows(), untouched);
    await page.evaluate(() => editor.commands.redo());
    assert.deepEqual(await rows(), ["1 Pa", "1 [rt]", "2 [Ch]", "body"]);

    // Joining: Backspace first turns a heading into text, which has no switch.
    assert.deepEqual(await edit(1, 0, 0, () => press("Backspace")), ["1 [Part]", "Ch", "body"]);

    // The switch is its own undo step, even straight after typing.
    await edit(1, 2, 2, async () => {
      await type("apter");
      await page.evaluate(async () => {
        const { sectionNumberingSwitch } = await import("/src/lib/heading-numbering.ts");
        sectionNumberingSwitch(editor.state, 0).run(editor.view);
      });
      await type("!");
    });
    assert.deepEqual(await rows(), ["1 Part", "2 [Chapter!]", "body"]);
    await page.evaluate(() => editor.commands.undo());
    assert.deepEqual(await rows(), ["1 Part", "2 [Chapter]", "body"]);
    await page.evaluate(() => editor.commands.undo());
    assert.deepEqual(await rows(), ["1 [Part]", "2 [Chapter]", "body"]);
    await page.evaluate(() => editor.commands.undo());
    assert.deepEqual(await rows(), untouched);
  } finally { await browser?.close(); await server.close(); }
});

test("documents without the switch do not take it from a paste", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    const takes = await page.evaluate(async () => {
      const { Editor } = await import("/@id/@tiptap/core");
      const Y = await import("/@id/yjs");
      const { noteExtensions } = await import("/src/lib/editor-schema.ts");
      return [{}, { markdown: true }, { reduced: true }].map(options => {
        const pasted = new Editor({ element: document.createElement("div"), extensions: noteExtensions({ document: new Y.Doc(), ...options }) });
        pasted.view.pasteHTML('<h2 data-number-section="true">Copied</h2>');
        const taken = JSON.stringify(pasted.getJSON()).includes('"numberSection":true');
        pasted.destroy();
        return taken;
      });
    });
    assert.deepEqual(takes, [true, false, false]);
  } finally { await browser?.close(); await server.close(); }
});
