import { browserHarness, waitForEditorSelection } from "./support/browser.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";

const { createServer, webkit } = browserHarness(import.meta.url);

let server, browser, page;
before(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  server = await createServer({ root, configFile: `${root}/vite.config.ts`, server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
  page = await browser.newPage();
  page.setDefaultTimeout(8000);
});
after(async () => { await browser?.close(); await server?.close(); });
async function load(query = "?short", width = 900, height = 800, target = page) {
  await target.setViewportSize({ width, height });
  // Resource load can lag the UI under contention; observe the editor below.
  await target.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/contents.html${query}`, { waitUntil: "commit" });
  await target.waitForFunction(() => !!window.editor);
  await target.evaluate(() => document.fonts.ready);
}
const popup = title => page.getByRole("region", { name: `Contents of ${title}`, exact: true });
const dash = name => page.locator(".toc-rail").getByRole("button", { name, exact: true });
const currentDash = '.toc-dash[data-active="true"]';
const names = locator => locator.evaluateAll(rows => rows.map(row => row.getAttribute("aria-label")));
const root = week => `Week ${week} - Intro to C Programming`;
const topic = (week, number) => `Week ${week} course topic ${number}`;
const detail = (week, number) => `Week ${week} topic ${number} details`;
const example = (week, number) => `Week ${week} topic ${number} example`;
async function selectHeading(title, body = false) {
  return page.evaluate(({ title, body }) => {
    const item = store.state.find(item => item.textContent === title);
    editor.commands.setTextSelection(body ? item.pos + item.node.nodeSize + 1 : item.pos + 1);
    return editor.state.selection.from;
  }, { title, body });
}
async function scrollToHeading(name) {
  const heading = page.locator(".tiptap").getByText(name, { exact: true });
  await heading.evaluate(el => el.scrollIntoView({ behavior: "instant", block: "start" }));
}
async function waitNames(selector, expected, target = page) {
  await target.waitForFunction(({ selector, expected }) => JSON.stringify([...document.querySelectorAll(selector)].map(el => el.getAttribute("aria-label"))) === JSON.stringify(expected), { selector, expected });
}

for (const query of ["?short", "?short&relative"]) {
  test(`rail follows pane scrolling with the caret in another section ${query}`, async () => {
    await load(query, 900, 360);
    const relative = query.includes("relative");
    const strip = relative ? [root(1), root(2)] : [root(1), topic(1, 1), topic(1, 2), root(2), topic(2, 1), topic(2, 2)];
    await waitNames(".toc-dash", strip);
    await waitNames(currentDash, [root(1)]);

    const caret = await selectHeading(detail(1, 2), true);
    await scrollToHeading(detail(2, 1));
    await waitNames(currentDash, [relative ? root(2) : topic(2, 1)]);
    await waitNames(".toc-dash", strip);
    assert.equal(await page.evaluate(() => editor.state.selection.from), caret);

    await scrollToHeading(root(2));
    await waitNames(currentDash, [root(2)]);

    await page.locator("main").evaluate(pane => { pane.scrollTop = 0; });
    await waitNames(currentDash, [root(1)]);
  });
}

test("reaching the note bottom highlights the last visible ancestor with the accent", async () => {
  await load("?short", 900, 360);
  await waitNames(currentDash, [root(1)]);
  await page.locator("main").evaluate(pane => { pane.scrollTop = pane.scrollHeight; });

  const last = topic(2, 2);
  await waitNames(currentDash, [last]);
  const color = await dash(last).locator("span").evaluate(el => {
    // Resolve the token with the same browser color serialization as the dash.
    const reference = document.createElement("span");
    reference.style.color = "var(--primary)";
    el.appendChild(reference);
    const accent = getComputedStyle(reference).color;
    reference.remove();

    return { actual: getComputedStyle(el).backgroundColor, accent };
  });
  assert.equal(color.actual, color.accent);
  await dash(last).hover();
  const lastRow = popup(last).getByRole("button", { name: detail(2, 2), exact: true });
  await lastRow.hover();
  await popup(detail(2, 2)).locator('.toc-item[aria-current="location"]')
    .and(page.getByRole("button", { name: example(2, 2), exact: true })).waitFor();
});

test("popup shows direct children and highlights their rail group", async () => {
  await load("?short", 900, 360);
  await dash(root(1)).hover();
  await waitNames(".toc-popup .toc-item", [root(1), topic(1, 1), topic(1, 2)]);
  await waitNames('.toc-dash[data-related="true"]', [root(1), topic(1, 1), topic(1, 2)]);
  await dash(root(2)).hover();
  await waitNames(".toc-popup .toc-item", [root(2), topic(2, 1), topic(2, 2)]);
  await waitNames('.toc-dash[data-related="true"]', [root(2), topic(2, 1), topic(2, 2)]);
  await dash(topic(2, 1)).hover();
  await waitNames(".toc-popup .toc-item", [topic(2, 1), detail(2, 1)]);
  await waitNames('.toc-dash[data-related="true"]', [topic(2, 1)]);
  await page.mouse.move(0, 0);
  await waitNames('.toc-dash[data-related="true"]', []);
});

test("folding a heading hides its child in the editor, rail and popup until unfolded", async () => {
  await load();
  await page.evaluate(() => editor.commands.setContent("<h1>One</h1><h2>Child</h2><h1>Two</h1><h2>Other</h2>"));
  const heading = page.locator(".tiptap h1").filter({ hasText: /^One$/ });
  const child = page.locator(".tiptap h2").filter({ hasText: /^Child$/ });
  const strip = ["One", "Child", "Two", "Other"];
  await waitNames(".toc-dash", strip);
  await dash("One").hover();
  await waitNames(".toc-popup .toc-item", ["One", "Child"]);

  await popup("One").getByRole("button", { name: "One", exact: true }).hover();
  await popup("One").getByRole("button", { name: "Fold One", exact: true }).click();
  await child.waitFor({ state: "hidden" });
  await waitNames(".toc-dash", ["One", "Two", "Other"]);
  await waitNames(".toc-popup .toc-item", ["One"]);
  assert.equal(await dash("One").getAttribute("data-folded"), "true");
  await popup("One").getByRole("button", { name: "Unfold One", exact: true }).waitFor();

  await heading.hover();
  await heading.getByRole("button", { name: "Unfold section", exact: true }).click();
  await child.waitFor();
  await waitNames(".toc-dash", strip);
  await dash("One").hover();
  await waitNames(".toc-popup .toc-item", ["One", "Child"]);
});

for (const width of [360, 700, 1400]) {
  test(`dense rail fits without scrolling and scrubs to exactly the pointed dash at ${width}px`, async () => {
    await load("", width, 360);
    await dash("Week 110 - C Programming").waitFor();
    assert.ok(await page.locator(".toc-rail").getByRole("button").count() > 100, "exercise a dense outline");
    const bounds = await page.locator(".toc-rail").boundingBox();
    assert.ok(bounds.height <= 216.1);
    assert.ok(await page.locator(".toc-rail").evaluate(el => el.scrollHeight <= el.clientHeight + 1));
    for (const fraction of [0.03, 0.5, 0.97]) {
      const x = bounds.x + bounds.width - 2;
      const y = bounds.y + bounds.height * fraction;
      // Dense rows can be smaller than a device pixel. Assert against the
      // browser's actual event target, which includes its input rounding.
      await page.evaluate(() => {
        window.railTitle = null;
        document.addEventListener("pointermove", event => {
          window.railTitle = event.target.closest(".toc-dash")?.getAttribute("aria-label");
        }, { once: true });
      });
      await page.mouse.move(x, y);
      const title = await page.evaluate(() => window.railTitle);
      assert.ok(title);
      await page.waitForFunction(title => document.querySelector(".toc-popup .toc-item")?.getAttribute("aria-label") === title, title);
      const box = await popup(title).boundingBox();
      assert.ok(box.x >= 16 && box.x + box.width <= width - 16, `popup for ${title} fits at ${width}px`);
      assert.ok(box.y >= 80 && box.y + box.height <= 344.1);
    }
    assert.equal(await page.locator("main").evaluate(el => el.scrollTop), 0);
  });
}

test("a descendant flyout stays open while the pointer enters it and its row navigates", async () => {
  await load("?short", 900, 360);
  await dash(root(2)).hover();
  assert.equal(await dash(detail(2, 1)).count(), 0);
  const branch = topic(2, 1);
  await popup(root(2)).getByRole("button", { name: branch, exact: true }).hover();
  const child = popup(branch).getByRole("button", { name: detail(2, 1), exact: true });
  await child.hover();
  // Dwell past the grace period before choosing a row in the popup.
  await page.waitForTimeout(400);
  assert.ok(await child.isVisible());
  await child.click();
  await popup(root(2)).waitFor({ state: "detached" });
  await waitNames(currentDash, [branch]);
  await dash(branch).hover();
  await waitNames('.toc-popup .toc-item[aria-current="location"]', [detail(2, 1)]);
});

test("keyboard moves between dashes, enters children, and Escape closes and restores focus", async () => {
  await load("?short", 900, 360);
  await page.keyboard.press("Tab");
  await dash(root(1)).focus();
  await popup(root(1)).waitFor();
  await page.keyboard.press("ArrowDown");
  await waitNames(".toc-dash:focus", [topic(1, 1)]);
  await page.keyboard.press("ArrowLeft");
  await waitNames(".toc-popup .toc-item:focus", [topic(1, 1)]);
  await page.keyboard.press("ArrowDown");
  await waitNames(".toc-popup .toc-item:focus", [detail(1, 1)]);
  await page.keyboard.press("ArrowLeft");
  await waitNames(".toc-popup .toc-item:focus", [example(1, 1)]);
  await page.keyboard.press("ArrowRight");
  await waitNames(".toc-popup .toc-item:focus", [detail(1, 1)]);
  await page.keyboard.press("Home");
  await waitNames(".toc-popup .toc-item:focus", [topic(1, 1)]);
  await page.keyboard.press("End");
  await waitNames(".toc-popup .toc-item:focus", [detail(1, 1)]);
  await page.keyboard.press("Escape");
  await popup(topic(1, 1)).waitFor({ state: "detached" });
  await waitNames(".toc-dash:focus", [topic(1, 1)]);
  await page.keyboard.press("Enter");
  await waitNames(currentDash, [topic(1, 1)]);
});

test("touch first tap opens, second tap navigates; native host still omits the TOC", async () => {
  const touch = await browser.newPage({ hasTouch: true });
  await load("?short", 900, 360, touch);
  const target = touch.locator(".toc-rail").getByRole("button", { name: root(2), exact: true });
  await target.tap();
  await touch.locator(".toc-popup").waitFor();
  assert.equal(await touch.locator("main").evaluate(el => el.scrollTop), 0);
  await target.tap();
  await touch.locator(".toc-popup").waitFor({ state: "detached" });
  await waitNames(currentDash, [root(2)], touch);
  await touch.close();
  const native = await browser.newPage();
  await native.addInitScript(() => { window.installTestBridge({ native: function() {} }); });
  await load("?short", 900, 800, native);
  assert.equal(await native.locator(".toc").count(), 0);
  await native.close();
});

test("popup renders numbered titles", async () => {
  await load("?short&numbered");
  const title = `1\u00a0${root(1)}`;
  const child = `1.1\u00a0${topic(1, 1)}`;
  await dash(title).hover();
  await popup(title).waitFor();
  assert.deepEqual(await names(popup(title).locator(".toc-item")), [title, child, `1.2\u00a0${topic(1, 2)}`]);
  await popup(title).getByRole("button", { name: child, exact: true }).hover();
  await popup(child).waitFor();
  assert.deepEqual(await names(popup(child).locator(".toc-item")), [`1.1.1\u00a0${detail(1, 1)}`, `1.1.1.1\u00a0${example(1, 1)}`]);
});

test("menu aim protects diagonal travel, releases outside the triangle, and expires when still", async () => {
  await load();
  // Pause ahead of the browser's clock rather than racing the host's wall clock.
  await page.clock.install({ time: 0 });
  try {
    await page.clock.pauseAt(60_000);
    const first = await dash(root(1)).boundingBox();
    const second = await dash(topic(1, 1)).boundingBox();
    const start = { x: Math.floor(first.x + first.width - 1), y: Math.floor(first.y + first.height / 2) };
    const crossing = { x: Math.ceil(second.x + 1), y: Math.floor(second.y + second.height / 2) };
    await page.mouse.move(start.x, start.y);
    await page.clock.runFor(130);
    await popup(root(1)).waitFor();
    await page.mouse.move(crossing.x, crossing.y);
    assert.ok(await popup(root(1)).isVisible());
    // Back toward the rail leaves the safe triangle and switches immediately.
    await page.mouse.move(start.x, crossing.y);
    await popup(topic(1, 1)).waitFor();
    // Vertical scrubbing switches without waiting for the aim timeout.
    await page.mouse.move(start.x, start.y);
    await popup(root(1)).waitFor();
    await page.mouse.move(crossing.x, crossing.y);
    assert.ok(await popup(root(1)).isVisible());
    await page.clock.runFor(1000);
    await popup(topic(1, 1)).waitFor();
    // Entering the popup cancels the pending switch.
    await page.mouse.move(start.x, start.y);
    await popup(root(1)).waitFor();
    await page.mouse.move(crossing.x, crossing.y);
    const box = await popup(root(1)).boundingBox();
    await page.mouse.move(box.x + box.width - 2, crossing.y);
    await page.clock.runFor(1000);
    assert.ok(await popup(root(1)).isVisible());
  } finally { await page.clock.resume(); }
});

test("long subtree popup scrolls internally and reveals its active heading", async () => {
  await load("?short&deep", 900, 360);
  const branch = "A long title about compilation and the many steps that a programmer takes to build a program";
  const title = `${detail(1, 1)} 24`;
  await scrollToHeading(title);
  await waitNames(currentDash, [branch]);
  const noteScroll = await page.locator("main").evaluate(el => el.scrollTop);
  await dash(branch).hover();
  const list = popup(branch);
  const activeRow = list.locator('.toc-item[aria-current="location"]');
  await activeRow.waitFor();
  assert.equal(await activeRow.getAttribute("aria-label"), title);
  assert.ok(await list.locator(".toc-item").count() > 20, "subtree exceeds the visible popup");
  const box = await list.boundingBox();
  assert.ok(box.y >= 80 && box.y + box.height <= 344.1);
  const popupScroll = await list.evaluate(el => el.scrollTop);
  assert.ok(popupScroll > 0);
  const active = await activeRow.boundingBox();
  assert.ok(active.y >= box.y && active.y + active.height <= box.y + box.height + 1);
  await list.hover();
  await page.mouse.wheel(0, -160);
  await page.waitForFunction(scroll => document.querySelector(".toc-popup").scrollTop < scroll, popupScroll);
  assert.equal(await page.locator("main").evaluate(el => el.scrollTop), noteScroll);
});

test("descendants preserve relative indentation and render inline math", async () => {
  await load("?short&numbered");
  await page.evaluate(() => editor.commands.setContent('<h1>Root</h1><h3>Formula <span data-type="inline-math">x^2</span></h3><h4>Detail</h4><h1>Sibling</h1>'));
  await dash("1 Root").hover();
  await waitNames(".toc-popup .toc-item", ["1\u00a0Root", "1.1\u00a0Formula x^2"]);
  const rootPanel = popup("1 Root");
  assert.equal(await rootPanel.locator(".katex").count(), 1);
  assert.equal(await rootPanel.locator(".katex annotation").textContent(), "x^2");
  const indentation = await rootPanel.locator(".toc-item").evaluateAll(rows => rows.map(row => {
    const range = document.createRange(); range.selectNodeContents(row); return range.getBoundingClientRect().left;
  }));
  assert.ok(indentation[0] < indentation[1]);
  await rootPanel.getByRole("button", { name: "1.1 Formula x^2", exact: true }).hover();
  const flyout = popup("1.1 Formula x^2");
  await flyout.waitFor();
  const parentBox = await rootPanel.boundingBox();
  const flyoutBox = await flyout.boundingBox();
  assert.ok(flyoutBox.x + flyoutBox.width < parentBox.x);
  await flyout.getByRole("button", { name: "1.1.1 Detail", exact: true }).click();
  await rootPanel.waitFor({ state: "detached" });
  await waitNames('.toc-dash[data-related="true"]', []);
});

test("hover reveals the chosen Contents focus action and keyboard unfocus restores the note", async () => {
  await load();
  // Add a leaf heading to exercise the single-dash Contents state.
  await page.evaluate(title => editor.commands.insertContentAt(editor.state.doc.content.size, `<h1>${title}</h1><p>Section text</p>`), root(3));
  await selectHeading(root(1));
  await dash(root(3)).hover();
  await popup(root(3)).getByRole("button", { name: root(3), exact: true }).hover();
  await popup(root(3)).getByRole("button", { name: `Focus on ${root(3)}`, exact: true }).click();
  await page.waitForFunction(() => !!document.querySelector('.section-focus-start'));
  assert.equal(await page.locator('.section-focus-start').textContent(), root(3));
  assert.equal(await page.locator('.tiptap h1').filter({ hasText: root(1) }).isVisible(), false);
  await popup(root(3)).waitFor({ state: "detached" });
  assert.equal(await dash(root(1)).count(), 0);
  const top = await page.locator('.section-focus-start').evaluate(node => node.getBoundingClientRect().top);
  await page.mouse.move(0, 0);
  await dash(root(3)).hover();
  const unfocus = popup(root(3)).getByRole("button", { name: `Unfocus ${root(3)}`, exact: true });
  await unfocus.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector('.section-focused'));
  assert.equal(await page.locator('.tiptap h1').filter({ hasText: root(1) }).isVisible(), true);
  await popup(root(3)).waitFor({ state: "detached" });
  await dash(root(1)).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), root(3));
  const restored = await page.locator('.tiptap h1').filter({ hasText: root(3) }).evaluate(node => node.getBoundingClientRect().top);
  assert.ok(Math.abs(restored - top) <= 1, 'Unfocus retains the section on screen');
});

test("Contents can unfocus a parent heading with the pointer or keyboard", async () => {
  const doc = new Y.Doc();
  const blocks = [
    ["Overview", 1], ["These notes cover how a compiler turns a source file into a program."],
    ["Compilation", 1], ["The compiler checks the source code before producing an object file."],
    ["Parsing", 2], ["The parser groups tokens according to the language's grammar."],
    ["Code generation", 2], ["The compiler turns the parsed program into machine instructions."],
    ["Linking", 1], ["The linker combines object files and resolves references between them."],
  ];
  doc.getXmlFragment("default").insert(0, blocks.map(([text, level]) => {
    const block = new Y.XmlElement(level ? "heading" : "paragraph");
    if (level) block.setAttribute("level", level);
    const title = new Y.XmlText();
    title.insert(0, text);
    block.insert(0, [title]);
    return block;
  }));
  const state = [...Y.encodeStateAsUpdate(doc)];
  doc.destroy();
  await page.addInitScript(state => {
    const updates = [];
    window.installTestBridge({ tauri: { invoke: async (command, args) => {
      if (command === "modules") return [{ id: "compiler", name: "Compiler notes" }];
      if (command === "get_content") return { state, updates: [...updates], files: [] };
      if (command === "add_update") {
        const saved = { id: updates.length + 1, bytes: args.bytes };
        updates.push(saved);
        return saved;
      }
      if (command === "plugin:window|is_fullscreen") return false;
      return [];
    } } });
  }, state);
  await page.setViewportSize({ width: 1150, height: 720 });
  await page.goto(`http://localhost:${server.httpServer.address().port}/compiler`, { waitUntil: "commit" });
  await page.locator(".tiptap[contenteditable=true]").waitFor();
  await page.evaluate(() => document.fonts.ready);

  const parent = "Compilation";
  const compilation = page.locator(".tiptap h1").getByText(parent, { exact: true });
  const noteHeadings = page.locator(".tiptap :is(h1, h2):visible");
  const notePosition = () => compilation.evaluate(heading => ({
    top: heading.getBoundingClientRect().top,
    selection: heading.closest(".tiptap").editor.state.selection.toJSON(),
  }));
  const pause = async () => { if (process.env.PROOF_DIR) await page.waitForTimeout(1000); };

  for (const method of ["pointer", "keyboard"]) {
    await dash(parent).hover();
    await popup(parent).getByRole("button", { name: parent, exact: true }).hover();
    const focus = popup(parent).getByRole("button", { name: `Focus on ${parent}`, exact: true });
    await focus.hover();
    await pause();
    await focus.click();
    await page.locator(".section-focus-start").getByText(parent, { exact: true }).waitFor();
    await popup(parent).waitFor({ state: "detached" });
    assert.deepEqual(await noteHeadings.allTextContents(), [parent, "Parsing", "Code generation"]);

    await page.getByText(blocks[3][0], { exact: true }).click();
    await waitForEditorSelection(page);
    const before = await notePosition();
    await pause();
    await dash(parent).hover();
    await popup(parent).getByRole("button", { name: parent, exact: true }).hover();
    const unfocus = popup(parent).getByRole("button", { name: `Unfocus ${parent}`, exact: true });
    await unfocus.hover();
    if (process.env.PROOF_DIR && method === "pointer") {
      await page.screenshot({ path: `${process.env.PROOF_DIR}/contents-unfocus-focused-parent.png` });
    }
    await pause();
    if (method === "pointer") {
      await unfocus.click();
    } else {
      await unfocus.focus();
      await page.keyboard.press("Enter");
      await waitNames(".toc-dash:focus", [parent]);
    }
    await page.locator(".section-focused").waitFor({ state: "detached" });
    assert.deepEqual(await noteHeadings.allTextContents(), blocks.filter(([, level]) => level).map(([text]) => text));
    const restored = await notePosition();
    assert.deepEqual(restored.selection, before.selection);
    assert.ok(Math.abs(restored.top - before.top) <= 1, "Unfocus retains the section on screen");
    await pause();
  }
});

test("deletion respects the focused section boundaries", async () => {
  const target = await browser.newPage();
  await target.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    Object.defineProperty(navigator, "userAgent", { value: "Macintosh" });
  });
  try {
    await load("?short", 900, 800, target);
    const original = "<h1>Before</h1><p>Previous text</p><h1>Focused</h1><p>Section text</p><h1>After</h1><p>Next text</p>";
    for (const { key, selection, expected = original, focused = true } of [
      { key: "Delete", selection: "end" },
      { key: "Control+d", selection: "end" },
      { key: "Delete", selection: "across", expected: original.replace("Section text", "Section tex") },
      { key: "Backspace", selection: "start", expected: original.replace("<h1>Focused</h1>", "<p>Focused</p>") },
      { key: "Delete", selection: "tail", expected: original.replace("Section text", "Section tex") },
      { key: "Delete", selection: "inside", expected: original.replace("Section text", "ection text") },
      { key: "Delete", selection: "end", focused: false, expected: original.replace("Section text</p><h1>After</h1>", "Section textAfter</p>") },
    ]) {
      const before = await target.evaluate(({ original, focused, selection }) => {
        editor.commands.showDocument();
        editor.commands.setContent(original);
        const { doc } = editor.state;
        const heading = doc.child(0).nodeSize + doc.child(1).nodeSize;
        const body = heading + doc.child(2).nodeSize;
        const end = body + doc.child(3).nodeSize - 1;
        const positions = {
          start: heading + 1,
          end,
          across: { from: end - 1, to: end + 3 },
          tail: { from: end - 1, to: end },
          inside: body + 1,
        };
        if (focused) editor.commands.showSection(heading);
        editor.commands.setTextSelection(positions[selection]);
        editor.view.focus();
        return editor.getJSON();
      }, { original, focused, selection });
      await waitForEditorSelection(target);
      await target.keyboard.press(key);
      const message = `${key} at ${selection}, focused=${focused}`;
      if (expected === original) {
        assert.deepEqual(await target.evaluate(() => editor.getJSON()), before, message);
      } else {
        const html = await target.evaluate(() => editor.getHTML().replace(/<h1 [^>]*>/g, "<h1>"));
        assert.equal(html, expected, message);
      }
    }
  } finally {
    await target.close();
  }
});
