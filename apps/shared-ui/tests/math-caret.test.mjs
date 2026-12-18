import { browserHarness, waitForEditorSelection } from "./support/browser.mjs";
// Caret movement around inline and block math, in a real WebKit (the engine
// behind Tauri on macOS). Rendered formulas hide their source, so native
// movement skips or sticks on them unless the math extensions step over it.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);

const root = fileURLToPath(new URL("..", import.meta.url));
let server, browser, page;

before(async () => {
  server = await createServer({
    root,
    configFile: `${root}/vite.config.ts`,
    server: { port: 0, strictPort: false },
    logLevel: "error",
  });
  await server.listen();
  browser = await webkit.launch();
  page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  const { port } = server.httpServer.address();
  await page.goto(`http://localhost:${port}/tests/browser/editor.html`);
  // TipTap schedules creation and initial selection work after construction.
  await page.waitForFunction(() => window.editor?.isInitialized);
  // Lets caretX() find the drawn caret in a screenshot.
  await page.addStyleTag({ content: ".tiptap { caret-color: rgb(255, 0, 0); }" });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

// Where the browser draws the caret, which can differ from where ProseMirror
// thinks it is. Read from a screenshot, retrying while the caret blinks off.
async function caretX() {
  for (let attempt = 0; attempt < 8; attempt++) {
    const png = await page.screenshot({ caret: "initial" });
    const x = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      let left = Infinity;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) {
          left = Math.min(left, (i / 4) % canvas.width);
        }
      }
      return left === Infinity ? null : left / devicePixelRatio;
    }, png.toString("base64"));
    if (x !== null) return x;
    await page.waitForTimeout(150);
  }
  throw new Error("caret not found in screenshot");
}

const text = (value) => ({ type: "text", text: value });
const p = (...content) => ({ type: "paragraph", content });
const h1 = (value) => ({ type: "heading", attrs: { level: 1 }, content: [text(value)] });
const math = (tex) =>
  tex ? { type: "inlineMath", content: [text(tex)] } : { type: "inlineMath" };
const block = (tex) => ({ type: "mathBlock", content: [text(tex)] });
const KEYS = { L: "ArrowLeft", R: "ArrowRight", U: "ArrowUp", D: "ArrowDown" };

// Presses each key and returns where the caret is before and after each one,
// as "<key><position><first letter of the block it is in>", e.g. "D8m".
async function walk(content, start, keys, expected) {
  await page.evaluate(content => editor.commands.setContent({ type: "doc", content }), content);
  // Formulas mount through IntersectionObserver and may request more fonts.
  // Finish that layout before testing native vertical movement.
  await page.waitForFunction(() => !document.querySelector("[data-render-pending]"));
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(start => { editor.commands.setTextSelection(start); editor.view.focus(); }, start);
  await waitForEditorSelection(page);
  const caret = () =>
    page.evaluate(() => {
      const { head, $head } = editor.state.selection;
      return `${head}${$head.parent.type.name[0]}`;
    });
  const layout = () => page.evaluate(() => new Promise(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await layout();
  const steps = [await caret()];
  for (const [index, key] of [...keys].entries()) {
    await page.keyboard.press(KEYS[key]);
    await layout();
    // Native selectionchange can arrive after keyup. Wait for this step's
    // expected caret, including deliberate no-ops at document boundaries.
    await page.waitForFunction(({ target, previous }) => {
      const { head, $head } = editor.state.selection;
      const actual = `${head}${$head.parent.type.name[0]}`;
      return target ? actual === target : actual !== previous;
    }, { target: expected?.split(" ")[index + 1].slice(1), previous: steps.at(-1).replace(/^[LRUD]/, "") });
    await waitForEditorSelection(page);
    steps.push(key + (await caret()));
  }
  return steps.join(" ");
}

async function assertWalk(content, start, keys, expected) {
  assert.equal(await walk(content, start, keys, expected), expected);
}

test("left and right step through an inline formula one character at a time", async () => {
  await assertWalk([p(text("ab "), math("x^2"), text(" cd"))], 1, "RRRRRRRRRRLLLLLLLLLL",
    "1p R2p R3p R4p R5i R6i R7i R8i R9p R10p R11p " +
      "L10p L9p L8i L7i L6i L5i L4p L3p L2p L1p",
  );
});

test("right reaches the end of a line that ends in a formula, then down and up", async () => {
  await assertWalk([p(text("ab "), math("x^2")), p(text("next"))], 1, "RRRRRRRRDU",
    "1p R2p R3p R4p R5i R6i R7i R8i R9p D15p U9p",
  );
});

test("up and down cross a line with an inline formula", async () => {
  await assertWalk(
    [p(text("line one here")), p(text("ab "), math("x^2"), text(" cd")), p(text("line three"))],
    3,
    "DDDUUU",
    "3p D17p D31p D39p U17p U3p U1p",
  );
});

// Explicit groups keep the caret fixtures independent of greedy script shorthand.
test("up and down stop beside a formula that is alone on its line", async () => {
  await assertWalk(
    [p(text("line one here")), p(math("x^{2}+y^{2}")), p(text("line three"))],
    3,
    "DDDUUU",
    "3p D16p D31p D41p U29p U9p U1p",
  );
});

test("down and up wrap through a formula that spans two lines", async () => {
  const long = String.raw`AA7B_{16} = 10*16^{3}+10*16^{2}+7*16^{1}+11*16 = 43643_{10}`;
  const steps = (
    await walk([p(text("hexadecimal system - "), math(long), text(" (0x)")), p(text("next line"))], 3, "DDUU")
  ).split(" ");
  assert.notEqual(steps[1], "D3p", "down got stuck on the first line");
  const nextLineStart = "hexadecimal system - ".length + long.length + " (0x)".length + 5;
  const down = Number(steps[2].slice(1, -1));
  assert.ok(steps[2].endsWith("p") && down >= nextLineStart && down <= nextLineStart + 9,
    "down did not reach the next paragraph");
  assert.notEqual(steps[3], steps[2].replace("D", "U"), "up got stuck");
});

test("up and down enter and leave a math block", async () => {
  await assertWalk([p(text("above")), block("x^2"), p(text("below"))], 3, "DDDUUU",
    "3p D8m D14p D18p U11m U5p U1p",
  );
});

test("left and right enter and leave a math block", async () => {
  await assertWalk([p(text("above")), block("x^2"), p(text("below"))], 6, "RRRRRRRLLLLLLL",
    "6p R8m R9m R10m R11m R13p R14p R15p " +
      "L14p L13p L11m L10m L9m L8m L6p",
  );
});

test("a math block right under a heading", async () => {
  await assertWalk([h1("Title"), block("x^2"), p(text("below"))], 3, "DDDUUU",
    "3h D8m D14p D18p U11m U4h U1h",
  );
});

test("two math blocks in a row", async () => {
  await assertWalk([p(text("above")), block("a"), block("b"), p(text("below"))], 3, "DDDDUUUU",
    "3p D8m D11m D15p D19p U12m U9m U3p U1p",
  );
});

// From inside a formula alone on its line, Left puts the caret in front of
// it, and it must be drawn there too, not after the formula.
for (const [name, formula] of [["an empty formula", math("")], ["a formula", math("x+y")]]) {
  test(`left out of ${name} alone on its line draws the caret in front`, async () => {
    const content = [p(text("above")), p(formula), p(text("below"))];
    await assertWalk(content, 9, "L", "9i L8p");
    const caret = await caretX();
    const { left, right } = await page.evaluate(() =>
      editor.view.dom.querySelector(".inline-math").getBoundingClientRect().toJSON(),
    );
    assert.ok(caret < left + (right - left) / 2, `caret drawn at ${caret}, formula spans ${left}-${right}`);

    await page.keyboard.type("z");
    assert.equal(
      await page.evaluate(() => editor.state.doc.child(1).textContent),
      `z${formula.content?.[0].text ?? ""}`,
    );
  });
}

test("PRI-336: typing after math and a card separator preserves the answer and caret", async () => {
  await page.evaluate(() => { editor.commands.setContent('<p></p>'); editor.view.focus(); });
  await page.keyboard.type("$x$::");
  await page.keyboard.type(" answer");
  await waitForEditorSelection(page);
  assert.equal(await page.evaluate(() => editor.state.doc.firstChild.textContent), "x:: answer");
  assert.equal(await page.evaluate(() => editor.state.selection.$head.parentOffset), 12);
});

test("PRI-337: arrows and clicks reach before list math with a separator", async () => {
  const content = [{ type: "bulletList", content: [{ type: "listItem", content: [p(math("x"), text(" :: x"))] }] }];
  const reset = () => page.evaluate(content => {
    editor.commands.setContent({ type: "doc", content });
    editor.commands.setTextSelection(4);
    editor.view.focus();
  }, content);
  await reset();
  await waitForEditorSelection(page);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.type("before ");
  assert.equal(await page.evaluate(() => editor.state.doc.firstChild.firstChild.firstChild.firstChild.text), "before ");
  await reset();
  await page.keyboard.press("Enter");
  const rect = await page.locator(".inline-math-widget").boundingBox();
  await page.mouse.click(rect.x + 1, rect.y + rect.height / 2);
  await page.keyboard.type("click ");
  assert.equal(await page.evaluate(() => editor.state.doc.firstChild.firstChild.firstChild.firstChild.text), "click ");
});

test("only the formula being edited mounts a source, while every formula stays in the document", async () => {
  const counts = await page.evaluate(() => {
    editor.commands.setContent({
      type: "doc",
      content: Array.from({ length: 100 }, () => ({
        type: "paragraph",
        content: [{ type: "inlineMath", content: [{ type: "text", text: "x" }] }],
      })),
    });
    const before = editor.state.doc;
    const count = () => editor.view.dom.querySelectorAll(".inline-math-source").length;
    const resting = count();
    editor.commands.setTextSelection(2);
    const editing = count();
    editor.commands.setTextSelection(1);
    editor.commands.selectAll();
    return [resting, editing, count(), before.eq(editor.state.doc),
      editor.view.dom.querySelectorAll(".inline-math-widget.is-selected").length,
      editor.view.dom.querySelectorAll("[data-render-pending]").length];
  });
  assert.deepEqual(counts, [0, 1, 0, true, 100, 100]);
});

test("select all leaves distant inline formulas lazy and preserves source when edited", async () => {
  const rows = Array.from({ length: 150 }, (_, index) => p(text("Formula "), math("x+" + index)));
  await page.evaluate(content => {
    editor.commands.setContent({ type: "doc", content });
    editor.commands.setTextSelection(1);
    editor.view.focus();
  }, rows);
  const first = page.locator(".inline-math-widget").first();
  const last = page.locator(".inline-math-widget").last();
  await first.locator(".katex").waitFor();
  await page.evaluate(() => editor.commands.selectAll());
  assert.equal(await page.locator(".inline-math-widget.is-selected").count(), rows.length);
  assert.equal(await last.getAttribute("data-render-pending"), "");
  await last.scrollIntoViewIfNeeded();
  await last.locator(".katex").waitFor();
  await page.evaluate(() => editor.commands.setTextSelection(editor.state.doc.content.size - 2));
  const source = page.locator(".inline-math-source");
  await source.waitFor();
  assert.equal(await source.textContent(), "x+149");
  await waitForEditorSelection(page);
  await page.keyboard.type("Z");
  assert.equal(await page.evaluate(() => editor.state.doc.lastChild.lastChild.textContent), "x+149Z");
});

test("caret helpers follow selection endpoints without moving adjacent formulas", async () => {
  const content = [p(math("x"), math("y")), p(math("z")), p(math("a"), text(" b"))];
  await page.evaluate(content => {
    editor.commands.setContent({ type: "doc", content });
    editor.commands.setTextSelection(1);
    editor.view.focus();
  }, content);
  await page.waitForFunction(() => !document.querySelector("[data-render-pending]"));
  await page.evaluate(() => document.fonts.ready);
  const geometry = await page.evaluate(() => {
    const root = editor.view.dom;
    const positions = () => [...root.querySelectorAll("p, .inline-math-widget")].map(node => {
      const { x, y, width, height } = node.getBoundingClientRect();
      return [x, y, width, height];
    });
    const initial = positions();
    return [1, 4, 7, 9, 12, { from: 1, to: 12 }].map(selection => {
      editor.commands.setTextSelection(selection);
      return [root.querySelectorAll('img[aria-hidden="true"]').length, JSON.stringify(initial) === JSON.stringify(positions())];
    });
  });
  assert.deepEqual(geometry, [[1, true], [1, true], [1, true], [1, true], [1, true], [2, true]]);
  const target = page.locator(".inline-math-widget").nth(1);
  // Chromium's first clickable fragment can be the padding that intentionally
  // places the caret between the formulas. Click the center of the whole glyph.
  const rect = await target.boundingBox();
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.waitForFunction(() => editor.state.selection.$head.parent.type.name === "inlineMath");
  await waitForEditorSelection(page);
  await page.keyboard.type("Z");
  const result = await page.evaluate(() => editor.state.doc.firstChild.children.map(node => node.textContent));
  assert.equal(result[0], "x");
  assert.match(result[1], /^(yZ|Zy)$/);
});
