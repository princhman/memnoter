import { browserHarness } from "./support/browser.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";

const { createServer, webkit } = browserHarness(import.meta.url);

test("real card decorations hide braces and tint prose and rendered math in either theme", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    await page.evaluate(() => editor.commands.setContent({ type: "doc", content: [
      { type: "paragraph", content: [{ type: "text", text: "Recall {{answer " }, { type: "inlineMath", content: [{ type: "text", text: "x^2" }] }, { type: "text", text: "}}" }] },
      { type: "paragraph", content: [{ type: "text", text: "Question :: Answer" }] },
    ] }));
    for (const dark of [false, true]) for (const active of [false, true]) {
      await page.evaluate(({ dark, active }) => {
        document.documentElement.classList.toggle("dark", dark);
        editor.commands.setTextSelection(active ? 5 : editor.state.doc.content.size - 1);
      }, { dark, active });
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
      const styles = await page.evaluate(() => {
        const read = selector => [...document.querySelectorAll(selector)].map(el => {
          const s = getComputedStyle(el); const r = el.getBoundingClientRect();
          return { text: el.textContent, size: parseFloat(s.fontSize), display: s.display, background: s.backgroundColor, shadow: s.boxShadow, width: r.width, height: r.height };
        });
        return { braces: read(".cloze-brace"), text: read(".cloze-text"), math: read(".cloze-math.inline-math-widget") };
      });
      assert.ok(styles.braces.length >= 2);
      assert.ok(styles.braces.every(s => s.size === 0 && s.display !== "none"));
      assert.ok(styles.text.length > 0 && styles.math.length > 0);
      for (const s of [...styles.text, ...styles.math]) {
        assert.notEqual(s.background, "rgba(0, 0, 0, 0)");
        assert.notEqual(s.shadow, "none", "answers remain underlined");
      }
      assert.ok(styles.text.some(s => s.width > 0 && s.height > 0));
      assert.ok(styles.math.every(s => s.width > 0 && s.height > 0));
      assert.equal(styles.text[0].background, styles.math[0].background);
    }
    assert.equal(await page.evaluate(() => editor.state.doc.textContent), "Recall {{answer x^2}}Question :: Answer");
  } finally { await browser?.close(); await server.close(); }
});

test("group editing, hover and dot focus preserve geometry while exposing syntax and answer details", async () => {
  const server = await createServer({ root: fileURLToPath(new URL("..", import.meta.url)), server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen(); browser = await webkit.launch();
    const page = await browser.newPage();
    await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/selection.html`);
    await page.waitForFunction(() => !!window.editor);
    await page.evaluate(() => {
      const p = text => ({ type: "paragraph", content: [{ type: "text", text }] });
      editor.commands.setContent({ type: "doc", content: [p("Steps? ::list"), { type: "bulletList", content: ["First", "Second"].map(text => ({ type: "listItem", content: [p(text)] })) }, p("::end"), p("Why? ::block"), { ...p("Because "), content: [{ type: "text", text: "Because " }, { type: "inlineMath", content: [{ type: "text", text: "x^2" }] }] }, p("Another reason"), { type: "mathBlock", content: [{ type: "text", text: "x^2 + y^2" }] }, p("::end"), p("Outside"), p("ordinary {{cloze}}") ] });
      editor.commands.setCardSchedules([], Date.now());
    });
    const outside = async () => {
      await page.evaluate(() => { const e = editor; e.commands.setTextSelection(e.state.doc.content.size - 3); e.view.focus(); });
      await page.mouse.move(5, 5);
    };
    const metrics = () => page.evaluate(() => {
      const read = selector => [...document.querySelectorAll(selector)].map(el => {
        const s = getComputedStyle(el), r = el.getBoundingClientRect();
        return { visibility: s.visibility, color: s.color, height: r.height, width: r.width, x: r.x, y: r.y, shadow: s.boxShadow, background: s.backgroundColor };
      });
      const geometry = selector => [...document.querySelectorAll(selector)].map(el => {
        const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height];
      });
      return { geometry: { blocks: geometry('.tiptap > :not(.card-group-closer), .tiptap li > p'), dots: geometry('.card-group-question > .card-info') }, endMarkers: read('.card-group-end-marker'), markers: read(".card-group-opener"), closers: read(".card-group-closer"), answers: read(".card-group-answer-text"), content: editor.state.doc.toJSON() };
    });
    for (const dark of [false, true]) {
      await page.evaluate(dark => document.documentElement.classList.toggle("dark", dark), dark);
      await outside();
      const resting = await metrics();
      assert.equal(resting.markers.length, 2);
      assert.ok(resting.markers.every(s => s.color === "rgba(0, 0, 0, 0)" && s.width > 0));
      assert.ok(resting.closers.every(s => s.height === 0));
      assert.ok(resting.answers.every(s => s.shadow === "none" && s.background === "rgba(0, 0, 0, 0)"));
      assert.equal(await page.getByText(/Reveal one by one|Reveal together|[12]\/2/).count(), 0);
      for (const [groupIndex, answerIndex] of [[0, 0], [1, 2]]) {
        // Place the caret inside an answer, rather than only on the question.
        await page.evaluate(groupIndex => {
          let at = 0; const target = groupIndex ? "Because " : "First";
          editor.state.doc.descendants((node, pos) => { if (node.isTextblock && node.textContent.startsWith(target)) at = pos + 1; });
          editor.commands.setTextSelection(at); editor.view.focus();
        }, groupIndex);
        const active = await metrics();
        assert.notEqual(active.markers[groupIndex].color, "rgba(0, 0, 0, 0)");
        assert.ok(active.closers.every(s => s.height === 0), "editing source stays out of flow");
        assert.equal(active.endMarkers[groupIndex].visibility, 'visible');
        assert.equal(active.endMarkers[1 - groupIndex].visibility, 'hidden');
        assert.deepEqual(active.geometry, resting.geometry, "editing must not move or resize any block or dot");
        assert.equal(active.closers[1 - groupIndex].height, 0);
        assert.deepEqual([active.markers[groupIndex].x, active.markers[groupIndex].width], [resting.markers[groupIndex].x, resting.markers[groupIndex].width]);
        // Opening the closer must not move that group's question or answers.
        assert.deepEqual([active.answers[answerIndex].x, active.answers[answerIndex].y], [resting.answers[answerIndex].x, resting.answers[answerIndex].y]);
        await outside();
        const dot = page.locator('.card-group-question > .card-info').nth(groupIndex);
        await dot.hover();
        const hovered = await metrics();
        const clozeShadow = await page.locator('.cloze-text').evaluate(el => getComputedStyle(el).boxShadow);
        assert.equal(hovered.answers[answerIndex].shadow, clozeShadow);
        assert.notEqual(clozeShadow, "none");
        if (groupIndex === 1) {
          for (const selector of ['.card-group-answer-math.inline-math-widget', '.card-group-answer-formula .katex-display']) {
            assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).boxShadow), clozeShadow, "rendered math shares the answer underline");
          }
        }
        assert.equal(hovered.answers[groupIndex ? 0 : 2].shadow, "none", "the other card stays plain");
        assert.ok(hovered.closers.every(s => s.height === 0), "hovering does not reveal syntax");
        assert.deepEqual(hovered.geometry, resting.geometry);
        await page.mouse.move(5, 5);
        await dot.focus();
        const focused = await metrics();
        assert.deepEqual(focused.geometry, resting.geometry, "keyboard focus keeps all geometry fixed");
        assert.equal(focused.answers[answerIndex].shadow, clozeShadow);
        const description = groupIndex ? 'Block card: Reveals together' : 'List card: Reveals one by one';
        assert.equal(await dot.getAttribute('aria-label'), `${description}. Card details`);
        assert.equal(await dot.getByText(description, { exact: true }).isVisible(), true);
        assert.deepEqual(hovered.content, resting.content, "focus and hover do not edit saved syntax or identities");
      }
    }
  } finally { await browser?.close(); await server.close(); }
});

function clozeNote() {
  const doc = new Y.Doc();
  const node = (name, ...parts) => {
    const element = new Y.XmlElement(name);
    element.insert(0, parts.map(part => {
      if (typeof part !== "string") return part;
      const text = new Y.XmlText();
      text.insert(0, part);
      return text;
    }));
    return element;
  };
  const formula = node("mathBlock", "a^2 + b^2 = c^2");
  formula.setAttribute("cloze", true);
  doc.getXmlFragment("default").insert(0, [
    node("paragraph", "Plants make {{glucose}} in the leaves"),
    node("paragraph", "Energy is {{equal to ", node("inlineMath", "mc^2"), "}} at rest"),
    formula,
    node("paragraph", "Plain line"),
  ]);
  return Array.from(Y.encodeStateAsUpdate(doc));
}

test("the desktop setting hides cloze highlights except on the caret's line, and survives a reload", async () => {
  const server = await createServer({ server: { port: 0, strictPort: false }, logLevel: "error" });
  let browser;
  try {
    await server.listen();
    browser = await webkit.launch();
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.addInitScript(state => {
      window.installTestBridge({ tauri: { invoke: async (command, args) => {
        if (command.startsWith("plugin:")) return 1;
        if (command === "modules") return [{ id: "m1", name: "Biology", heading_numbering: false }];
        if (command === "get_content") return { state, updates: [], files: [] };
        if (command === "add_update") return { id: 1, bytes: args.bytes };
        return [];
      } } });
    }, clozeNote());
    const origin = `http://localhost:${server.httpServer.address().port}`;
    const line = text => page.locator(".tiptap > p", { hasText: text });
    const noteShown = async () => {
      await page.locator(".tiptap .cloze-math-block .katex-display").waitFor();
      await line("Energy").locator(".cloze-math .katex").waitFor();
    };
    const openNote = async () => {
      await page.goto(`${origin}/m1`);
      await noteShown();
    };
    // Which clozes are marked, in note order, and where every line sits.
    const read = () => page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      const marked = selector => [...document.querySelectorAll(selector)].map(element => {
        const { backgroundColor, boxShadow } = getComputedStyle(element);
        const clear = "rgba(0, 0, 0, 0)";
        const parts = [backgroundColor !== clear, boxShadow !== "none" && !boxShadow.includes(clear)];
        if (parts[0] !== parts[1]) throw new Error(`Half-hidden highlight: ${backgroundColor}, ${boxShadow}`);
        return parts[0];
      });
      const every = selector => {
        const found = marked(selector);
        if (!found.length || new Set(found).size !== 1) throw new Error(`Mixed highlights for ${selector}: ${found}`);
        return found[0];
      };
      return {
        text: every(".tiptap > p:nth-of-type(1) .cloze-text"),
        mathText: every(".tiptap > p:nth-of-type(2) .cloze-text"),
        math: every(".tiptap > p:nth-of-type(2) .cloze-math"),
        formula: every(".tiptap .cloze-math-block .katex-display"),
        lines: [...document.querySelectorAll(".tiptap > p")].slice(0, 2).map(p => {
          const { x, y, width, height } = p.getBoundingClientRect();
          return [x, y, width, height];
        }),
      };
    });
    const clickLine = async text => {
      // The far end of the line, clear of its formula and its card dot.
      const box = await line(text).boundingBox();
      await line(text).click({ position: { x: box.width - 5, y: box.height / 2 } });
      await page.waitForFunction(text => {
        const { anchorNode } = getSelection();
        return (anchorNode?.nodeType === 1 ? anchorNode : anchorNode?.parentElement)?.closest(".tiptap > p")?.textContent.includes(text);
      }, text);
    };
    const setHidden = async hidden => {
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await page.getByRole("searchbox", { name: "Search settings" }).fill("cloze highlights");
      const toggle = checked => page.getByRole("switch", { name: "Hide cloze highlights", checked });
      await toggle(!hidden).click();
      await toggle(hidden).waitFor();
      // Back within the running app, so the open window must apply the change.
      await page.goBack();
      await noteShown();
    };

    await openNote();
    await clickLine("Plain line");
    const shown = await read();
    assert.deepEqual({ ...shown, lines: null }, { text: true, mathText: true, math: true, formula: true, lines: null }, "highlights show by default");

    await setHidden(true);
    await clickLine("Plain line");
    const hidden = { text: false, mathText: false, math: false, formula: false, lines: shown.lines };
    assert.deepEqual(await read(), hidden, "applies without a reload");
    await openNote();
    await clickLine("Plain line");
    assert.deepEqual(await read(), hidden, "survives a reload");
    await clickLine("Plants");
    assert.deepEqual(await read(), { ...hidden, text: true });
    await clickLine("Energy");
    assert.deepEqual(await read(), { ...hidden, mathText: true, math: true });
    // Editing a block formula shows its source, so only its own mark matters.
    await page.locator(".tiptap .cloze-math-block .katex-display").click();
    await page.locator(".tiptap .cloze-math-block.is-editing").waitFor();
    const { lines: _, ...editing } = await read();
    assert.deepEqual(editing, { text: false, mathText: false, math: false, formula: true });

    await setHidden(false);
    await clickLine("Plain line");
    assert.deepEqual(await read(), shown);
  } finally { await browser?.close(); await server.close(); }
});
