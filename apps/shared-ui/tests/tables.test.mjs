import { browserHarness, waitForEditorSelection } from "./support/browser.mjs";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const { createServer, webkit } = browserHarness(import.meta.url);

let server, browser, page;
before(async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  server = await createServer({ root, configFile: `${root}/vite.config.ts`, server: { port: 0, strictPort: false }, logLevel: "error" });
  await server.listen();
  browser = await webkit.launch();
  page = await browser.newPage();
  // Enable Chromium file chooser interception before the keyboard opens it.
  page.on("filechooser", () => {});
  page.on("pageerror", console.error);
  await page.goto(`http://localhost:${server.httpServer.address().port}/tests/browser/tables.html`);
  await page.waitForFunction(() => !!window.editor);
});
after(async () => { await browser?.close(); await server?.close(); });

async function fresh() {
  await page.evaluate(() => {
    editor.commands.setContent("<p></p>");
    editor.commands.focus();
  });
  await page.waitForFunction(() => document.activeElement === editor.view.dom && editor.state.selection.empty);
}
async function insert() {
  await fresh();
  await page.evaluate(() => execEditor(editor, "insertTable"));
}
async function cell(index, end = false) {
  await page.evaluate(({ index, end }) => {
    const cells = [];
    editor.state.doc.descendants((node, pos) => {
      if (["tableCell", "tableHeader"].includes(node.type.name)) cells.push({ node, pos });
    });
    const { node, pos } = cells[index];
    editor.commands.setTextSelection(pos + (end ? node.nodeSize - 2 : 2));
    editor.commands.focus();
  }, { index, end });
}
async function counts() {
  return page.evaluate(() => {
    const result = { table: 0, tableRow: 0, tableHeader: 0, tableCell: 0 };
    editor.state.doc.descendants(node => { if (node.type.name in result) result[node.type.name]++; });
    editor.state.doc.check();
    return result;
  });
}

test("slash insertion and contextual actions are scoped to tables", async () => {
  await fresh();
  await page.keyboard.type("/table");
  await page.getByRole("option", { name: /^Table(?:\s|$)/ }).waitFor();
  assert.equal(await page.getByRole("option", { name: "Add row below" }).count(), 0);
  await page.keyboard.press("Enter");
  assert.deepEqual(await counts(), { table: 1, tableRow: 3, tableHeader: 3, tableCell: 6 });
  await page.keyboard.type("/row");
  await page.getByRole("option", { name: "Add row below" }).click();
  assert.equal((await counts()).tableRow, 4);
});

test("selection toolbar alignment follows table and container widths without changing selection", async () => {
  await insert();
  await cell(0);
  await page.keyboard.type("selected text");
  await page.evaluate(() => {
    const to = editor.state.selection.to;
    editor.commands.setTextSelection({ from: to - 13, to });
  });
  const alignment = page.getByRole("toolbar", { name: "Text formatting" }).getByRole("button", { name: "Align center", exact: true });
  await alignment.waitFor({ state: "visible" });
  assert.equal(await alignment.isDisabled(), true);
  await page.evaluate(() => {
    editor.commands.command(({ tr, dispatch }) => {
      tr.doc.descendants((node, pos) => {
        if (["tableCell", "tableHeader"].includes(node.type.name)) tr.setNodeMarkup(pos, null, { ...node.attrs, colwidth: [80] });
      });
      dispatch?.(tr);
      return true;
    });
  });
  await page.waitForFunction(() => !document.querySelector('[aria-label="Text formatting"] button[aria-label="Align center"]').disabled, null, { timeout: 3000 });
  await page.evaluate(() => { document.querySelector(".tiptap").parentElement.style.width = "200px"; });
  await page.waitForFunction(() => document.querySelector('[aria-label="Text formatting"] button[aria-label="Align center"]').disabled);
  await page.evaluate(() => { document.querySelector(".tiptap").parentElement.style.width = "420px"; });
  await page.waitForFunction(() => !document.querySelector('[aria-label="Text formatting"] button[aria-label="Align center"]').disabled);
  assert.equal(await page.evaluate(() => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to)), "selected text");
  await page.evaluate(() => { document.querySelector(".tiptap").parentElement.style.removeProperty("width"); });
});

test("Tab precedes prose spacing, Shift-Tab goes back, final Tab adds a row", async () => {
  await insert();
  await cell(0);
  const start = await page.evaluate(() => editor.state.selection.from);
  await page.keyboard.press("Tab");
  assert.ok(await page.evaluate(() => editor.state.selection.from) > start);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => editor.state.selection.from), start);
  await cell(8);
  await page.keyboard.press("Tab");
  assert.equal((await counts()).tableRow, 4);
  assert.equal(await page.evaluate(() => editor.state.doc.textContent.includes("\t")), false);
});

test("cell editing preserves table boundaries and note sections", async () => {
  await fresh();
  await page.keyboard.press("ControlOrMeta+Alt+1");
  assert.equal(await page.evaluate(() => editor.state.selection.$from.parent.type.name), "heading", "the shortcut changes headings outside a table");
  await insert();
  await cell(0);
  await page.keyboard.type("alpha -> beta");
  assert.match(await page.evaluate(() => editor.state.doc.textContent), /alpha → beta/);
  await page.keyboard.press("Enter");
  await page.keyboard.type("second");
  await page.keyboard.press("Alt+ArrowUp");
  assert.equal(await page.evaluate(() => editor.state.selection.$from.parent.textContent), "second");
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("ControlOrMeta+Alt+1");
  assert.equal(await page.evaluate(() => editor.state.selection.$from.parent.type.name), "paragraph");
  assert.equal(await page.evaluate(() => editor.commands.insertSection("sibling")), false);
  await cell(0);
  const before = await page.evaluate(() => editor.getJSON());
  await page.keyboard.press("Backspace");
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
  assert.deepEqual(await counts(), { table: 1, tableRow: 3, tableHeader: 3, tableCell: 6 });
});

test("cell selection offers table actions while text in a cell keeps text formatting", async () => {
  await insert();
  await cell(0);
  await page.keyboard.type("select me");
  await page.evaluate(() => {
    const pos = editor.state.selection.from;
    editor.commands.setTextSelection({ from: pos - 9, to: pos });
  });
  await page.getByRole("button", { name: "Bold", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("toolbar", { name: "Table actions", exact: true }).waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const cells = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "tableHeader") cells.push(pos); });
    editor.commands.setCellSelection({ anchorCell: cells[0], headCell: cells[1] });
  });
  await page.getByRole("button", { name: "Merge cells", exact: true }).waitFor({ state: "visible" });
  assert.equal(await page.getByRole("button", { name: "Bold", exact: true }).count(), 0);
  await page.getByRole("button", { name: "Merge cells", exact: true }).click();
  assert.equal((await counts()).tableHeader, 2);
  await page.getByRole("button", { name: "Split cell", exact: true }).click();
  assert.equal((await counts()).tableHeader, 3);
});

test("edges appear on hover and caret, append at the end, and stay out of saved content", async () => {
  await fresh();
  await page.evaluate(() => {
    editor.commands.setContent('<p>outside</p><table><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p>C</p></td><td><p>D</p></td></tr></table>');
    editor.commands.setTextSelection(1);
  });
  await page.mouse.move(700, 500);
  const row = page.getByRole("button", { name: "Add row", exact: true });
  const column = page.getByRole("button", { name: "Add column", exact: true });
  await row.waitFor({ state: "hidden" });
  await page.locator("td").first().hover();
  await column.waitFor({ state: "visible" });
  await row.waitFor({ state: "visible" });
  const edge = await column.boundingBox();
  await page.mouse.move(edge.x - 3, edge.y + edge.height / 2);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await column.isVisible(), true, 'the Add column control remains reachable across the resize gutter');
  await column.click();
  assert.deepEqual(await page.locator("tr").first().locator("td").allTextContents(), ["A", "B", ""]);
  await cell(0);
  await page.mouse.move(700, 500);
  await row.click();
  assert.deepEqual(await page.locator("tr").nth(1).locator("td").allTextContents(), ["C", "D", ""]);
  assert.deepEqual(await page.locator("tr").last().locator("td").allTextContents(), ["", "", ""]);
  const saved = await page.evaluate(() => JSON.stringify(editor.getJSON()) + editor.getHTML());
  assert.doesNotMatch(saved, /button|toolbar|data-table-controls|table-edge|Add row|Add column/);
  await page.evaluate(() => { for (let i = 0; i < 6; i++) editor.commands.addColumnAfter(); });
  await page.locator(".tableWrapper").evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await page.waitForFunction(() => {
    const edge = document.querySelector('[aria-label="Add column"]');
    return edge && Math.abs(edge.getBoundingClientRect().left - 6 - document.querySelector('.tableWrapper').getBoundingClientRect().right) < 2;
  });
  await column.click();
  assert.equal(await page.locator("tr").first().locator("td").count(), 10);
});

test("caret toolbar adds on each side and deletes rows, columns, and the table", async () => {
  const toolbar = page.getByRole("toolbar", { name: "Table actions", exact: true });
  for (const [label, expected] of [
    ["Add row above", [["", ""], ["A", "B"], ["C", "D"]]],
    ["Add row below", [["A", "B"], ["", ""], ["C", "D"]]],
    ["Add column left", [["", "A", "B"], ["", "C", "D"]]],
    ["Add column right", [["A", "", "B"], ["C", "", "D"]]],
    ["Delete row", [["C", "D"]]],
    ["Delete column", [["B"], ["D"]]],
    ["Delete table", []],
  ]) {
    await fresh();
    await page.evaluate(() => editor.commands.setContent('<table><tr><td><p>A</p></td><td><p>B</p></td></tr><tr><td><p>C</p></td><td><p>D</p></td></tr></table>'));
    await cell(0);
    await toolbar.waitFor({ state: "visible" });
    assert.equal(await page.getByRole("toolbar", { name: "Text formatting" }).isVisible(), false);
    assert.equal(await toolbar.getByRole("button", { name: "Split cell", exact: true }).count(), 0);
    await toolbar.getByRole("button", { name: label, exact: true }).click();
    assert.deepEqual(await page.locator("tr").evaluateAll(rows => rows.map(row => Array.from(row.cells, c => c.textContent))), expected, label);
  }
});

test("Yjs round trip preserves cell content, merges, edits, deletion and undo", async () => {
  await insert();
  await cell(0);
  await page.keyboard.type("Question :: {{Answer}}");
  await cell(1);
  await page.keyboard.type("Other :: Value");
  const result = await page.evaluate(async () => {
    stopCapture();
    const cells = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === "tableHeader") cells.push(pos); });
    editor.commands.setCellSelection({ anchorCell: cells[0], headCell: cells[1] });
    editor.commands.mergeCells();
    const merged = editor.getJSON();
    editor.commands.undo();
    const mergeUndo = editor.state.doc.firstChild.child(0).childCount;
    editor.commands.redo();
    const mergeRedo = editor.getJSON();
    const cards = extractCards(editor.state.doc);
    const search = extractFromDoc(editor.state.doc);
    const persistedSearch = extractFromYDoc(documentY);
    const clone = cloneEditor();
    await new Promise(resolve => setTimeout(resolve, 40));
    const restored = clone.editor.getJSON();
    clone.editor.destroy(); clone.document.destroy();
    stopCapture();
    editor.commands.deleteTable();
    const deleted = editor.state.doc.textContent;
    editor.commands.undo();
    const undo = editor.getJSON();
    editor.commands.redo();
    const redo = editor.state.doc.textContent;
    return { merged, mergeUndo, mergeRedo, restored, cards, search, persistedSearch, deleted, undo, redo };
  });
  assert.equal(result.mergeUndo, 3);
  assert.deepEqual(result.mergeRedo, result.merged);
  assert.deepEqual(result.restored, result.merged);
  assert.deepEqual(result.undo, result.merged);
  assert.equal(result.deleted, "");
  assert.equal(result.redo, "");
  assert.deepEqual(result.search, result.persistedSearch);
  assert.equal(result.search.body, "Question :: {{Answer}}\nOther :: Value");
  assert.deepEqual(result.cards.map(card => card.kind), ["cloze", "basic"]);
  assert.ok(result.cards.every(card => card.blockId));
});

test("wide tables scroll inside the note in light and dark themes", async () => {
  await insert();
  for (const dark of [false, true]) {
    const dimensions = await page.evaluate(dark => {
      window.document.documentElement.classList.toggle("dark", dark);
      for (let i = 0; i < 8; i++) editor.commands.addColumnAfter();
      const wrapper = window.document.querySelector(".tableWrapper");
      return { width: wrapper.clientWidth, scroll: wrapper.scrollWidth, overflow: getComputedStyle(wrapper).overflowX };
    }, dark);
    assert.equal(dimensions.overflow, "auto");
    assert.ok(dimensions.width <= 420);
    assert.ok(dimensions.scroll > dimensions.width);
  }
});

test("schemas without tables preserve unsupported content and open read-only", async () => {
  await insert();
  const result = await page.evaluate(async () => {
    const clone = cloneEditor(true);
    const original = clone.initialBytes;
    await new Promise(resolve => setTimeout(resolve, 40));
    const beforeEdit = clone.document.getXmlFragment("default").toString();
    clone.editor.commands.insertContent("legacy edit");
    const afterEdit = clone.document.getXmlFragment("default").toString();
    const bytes = Array.from(Y.encodeStateAsUpdate(clone.document));
    const editable = clone.editor.isEditable;
    clone.editor.destroy(); clone.document.destroy();
    return { beforeEdit, afterEdit, original, bytes, editable };
  });
  assert.equal(result.beforeEdit.includes("<table>"), true);
  assert.equal(result.afterEdit, result.beforeEdit);
  assert.deepEqual(result.bytes, result.original);
  assert.equal(result.editable, false);
});

test("arrows leave a table and images round-trip within cells", async () => {
  await fresh();
  await page.evaluate(() => editor.commands.setContent("<p>before</p><table><tr><td><p>cell</p></td></tr></table><p>after</p>"));
  await cell(0);
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => editor.state.selection.$from.parent.textContent), "before");
  await cell(0, true);
  await page.keyboard.press("ArrowDown");
  assert.equal(await page.evaluate(() => editor.state.selection.$from.parent.textContent), "after");
  await cell(0);
  const result = await page.evaluate(async () => {
    execEditor(editor, "insertImage", { fileId: "table-image", alt: "cell image" });
    const image = editor.getJSON().content.find(node => node.type === "table").content[0].content[0].content.find(node => node.type === "image");
    const clone = cloneEditor();
    await new Promise(resolve => setTimeout(resolve, 40));
    const restored = clone.editor.getJSON().content.find(node => node.type === "table").content[0].content[0].content.find(node => node.type === "image");
    clone.editor.destroy(); clone.document.destroy();
    return { image, restored };
  });
  assert.equal(result.image.attrs.fileId, "table-image");
  assert.deepEqual(result.image, result.restored);
});

test("fold and focus treat a table as section content and outline ignores its cells", async () => {
  await fresh();
  const result = await page.evaluate(() => {
    editor.commands.setContent('<h1>First</h1><table><tr><td><p>cell text</p></td></tr></table><h1>Second</h1><p>visible</p>');
    editor.commands.setTextSelection(1);
    const headings = [];
    editor.state.doc.forEach((node, pos) => { if (node.type.name === "heading") headings.push(pos); });
    editor.commands.foldCurrentSection();
    const folded = getComputedStyle(window.document.querySelector(".tableWrapper")).display;
    editor.commands.unfoldCurrentSection();
    editor.commands.showSection(headings[1]);
    const focused = getComputedStyle(window.document.querySelector(".tableWrapper")).display;
    editor.commands.showDocument();
    const shown = getComputedStyle(window.document.querySelector(".tableWrapper")).display;
    return { folded, focused, shown, headings: headings.length };
  });
  assert.equal(result.folded, "none");
  assert.equal(result.focused, "none");
  assert.notEqual(result.shown, "none");
  assert.equal(result.headings, 2);
});

test("insertion and cell text edits have reversible collaborative history", async () => {
  await fresh();
  const result = await page.evaluate(() => {
    stopCapture();
    execEditor(editor, "insertTable");
    editor.commands.undo();
    const insertionUndone = editor.state.doc.textContent === "" && !editor.isActive("table");
    editor.commands.redo();
    stopCapture();
    editor.commands.insertContent("edited cell");
    editor.commands.undo();
    const editUndone = editor.state.doc.textContent;
    editor.commands.redo();
    const editRedone = editor.state.doc.textContent;
    return { insertionUndone, editUndone, editRedone };
  });
  assert.equal(result.insertionUndone, true);
  assert.equal(result.editUndone, "");
  assert.equal(result.editRedone, "edited cell");
  assert.equal((await counts()).table, 1);
});

test("MoveLines never reorders cells or rows at a cell boundary", async () => {
  await fresh();
  await page.evaluate(() => editor.commands.setContent('<p>before</p><table><tr><td><p>one</p></td><td><p>two</p></td></tr><tr><td><p>three</p></td><td><p>four</p></td></tr></table><p>after</p>'));
  await cell(1);
  const before = await page.evaluate(() => editor.getJSON());
  await page.keyboard.press("Alt+ArrowUp");
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
  await cell(2);
  await page.keyboard.press("Alt+ArrowDown");
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
});

test("block math conversion cannot lift selected cell content out of the table", async () => {
  await insert();
  await cell(0);
  await page.keyboard.type("formula");
  const before = await page.evaluate(() => editor.getJSON());
  const changed = await page.evaluate(() => {
    const to = editor.state.selection.from;
    editor.commands.setTextSelection({ from: to - 7, to });
    return editor.commands.toggleMathBlock();
  });
  assert.equal(changed, false);
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
});

test("/image keeps its file input attached until a pick, then hands over the images", async () => {
  await fresh();
  await page.keyboard.type("/image");
  await page.getByRole("option", { name: /^Image/, selected: true }).waitFor();
  const chooser = page.waitForEvent("filechooser");
  await page.keyboard.press("Enter");
  const picker = await chooser;
  // A detached input can be collected while the dialog is open, losing the pick.
  assert.equal(await page.evaluate(() => document.querySelectorAll("input[data-image-picker]").length), 1);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  await picker.setFiles({ name: "pixel.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(() => window.pickedImages.length === 1);
  assert.deepEqual(await page.evaluate(() => window.pickedImages), ["pixel.png"]);
  assert.equal(await page.evaluate(() => document.querySelectorAll("input[data-image-picker]").length), 0);
});

async function columnWidths() {
  return page.locator('tr').first().locator('td, th').evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().width));
}
async function dragBorder(index, delta, shift = false, finish = true) {
  const box = await page.locator('tr').first().locator('td, th').nth(index).boundingBox();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2 + delta, box.y + box.height / 2, { steps: 8 });
  if (finish) await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

test('column borders resize independently, Shift scales, and collaborative history persists once per drag', async () => {
  await insert();
  const original = await page.evaluate(() => editor.getJSON());
  const before = await columnWidths();
  await page.evaluate(() => {
    stopCapture(); window.resizeUpdates = 0;
    documentY.on('update', window.countResize = () => window.resizeUpdates++);
  });
  await dragBorder(0, -50, false, false);
  assert.equal(await page.evaluate(() => window.resizeUpdates), 0, 'preview must not write to Yjs');
  await page.mouse.up();
  const narrowed = await columnWidths();
  assert.ok(Math.abs(narrowed[0] - (before[0] - 50)) < 3, JSON.stringify({ before, narrowed }));
  assert.ok(Math.abs(narrowed[1] - before[1]) < 2);
  assert.ok(Math.abs(narrowed[2] - before[2]) < 2);
  assert.equal(await page.evaluate(() => window.resizeUpdates), 1);
  await page.evaluate(() => documentY.off('update', window.countResize));
  const resized = await page.evaluate(() => editor.getJSON());
  await page.evaluate(() => editor.commands.undo());
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), original);
  await page.evaluate(() => editor.commands.redo());
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), resized);
  await dragBorder(2, -30);
  const right = await columnWidths();
  assert.ok(Math.abs(right[0] - narrowed[0]) < 2);
  assert.ok(Math.abs(right[2] - (narrowed[2] - 30)) < 3);
  await dragBorder(2, 80, true);
  const scaled = await columnWidths();
  const ratio = scaled[0] / right[0];
  assert.ok(ratio > 1.1);
  for (let i = 1; i < scaled.length; i++) assert.ok(Math.abs(scaled[i] / right[i] - ratio) < 0.03);
  const saved = await page.evaluate(() => editor.getJSON());
  await dragBorder(0, 40, false, false);
  const result = await page.evaluate(async () => {
    const clone = cloneEditor();
    await new Promise(resolve => setTimeout(resolve, 40));
    const restored = clone.editor.getJSON();
    const table = clone.editor.state.doc.firstChild;
    const tr = clone.editor.state.tr;
    table.forEach((row, rowOffset) => row.forEach((cell, offset) => {
      tr.setNodeMarkup(2 + rowOffset + offset, null, { ...cell.attrs, colwidth: cell.attrs.colwidth.map(width => width + 10) });
    }));
    clone.editor.view.dispatch(tr);
    Y.applyUpdate(documentY, Y.encodeStateAsUpdate(clone.document));
    clone.editor.destroy(); clone.document.destroy();
    return restored;
  });
  await page.mouse.up();
  assert.deepEqual(result, saved);
  const remote = await columnWidths();
  remote.forEach((width, i) => assert.ok(Math.abs(width - scaled[i] - 10) < 2));
  assert.equal(await page.locator('.tableWrapper').evaluate(wrapper => wrapper.scrollWidth > wrapper.clientWidth), true);
  const remoteSaved = await page.evaluate(() => editor.getJSON());
  await dragBorder(0, 40, false, false);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), remoteSaved);
  assert.deepEqual(await columnWidths(), remote);
  await dragBorder(0, 40, false, false);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), remoteSaved);
  assert.deepEqual(await columnWidths(), remote);
  await page.evaluate(() => editor.view.dom.addEventListener('pointerdown', event => { window.tablePointer = event.pointerId; }, { once: true }));
  await dragBorder(0, 40, false, false);
  await page.evaluate(() => editor.view.dom.releasePointerCapture(window.tablePointer));
  await page.mouse.move(700, 500);
  await page.mouse.up();
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), remoteSaved);
  assert.deepEqual(await columnWidths(), remote);
});

test('resized merged cells, appended columns, selection and read-only borders retain their behavior', async () => {
  await insert();
  await dragBorder(0, -200);
  const initial = await columnWidths();
  assert.ok(Math.abs(initial[0] - 48) < 2, 'columns can reach the 48px minimum');
  await page.evaluate(() => {
    const positions = [];
    editor.state.doc.descendants((node, pos) => { if (node.type.name === 'tableHeader') positions.push(pos); });
    editor.commands.setCellSelection({ anchorCell: positions[0], headCell: positions[1] });
    editor.commands.mergeCells();
  });
  await dragBorder(0, 35);
  const merged = await page.locator('tr').nth(1).locator('td').evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().width));
  assert.ok(Math.abs(merged[0] - initial[0]) < 2);
  assert.ok(Math.abs(merged[1] - initial[1] - 35) < 3, 'the merged right border targets its final column');
  assert.ok(Math.abs(merged[2] - initial[2]) < 2);
  await cell(0);
  await page.getByRole('button', { name: 'Split cell', exact: true }).click();
  await page.getByRole('button', { name: 'Add column', exact: true }).click();
  const added = await columnWidths();
  assert.equal(added.length, 4);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(added[i] - merged[i]) < 2);
  assert.ok(Math.abs(added[3] - 112) < 2);
  // The selection toolbar can still be fading out after the split.
  await cell(0);
  await page.getByRole('toolbar', { name: 'Table actions', exact: true })
    .getByRole('button', { name: 'Delete column', exact: true }).click();
  assert.equal((await columnWidths()).length, 3);
  const rows = await page.locator('tr').count();
  await page.getByRole('button', { name: 'Add row', exact: true }).click();
  assert.equal(await page.locator('tr').count(), rows + 1);
  await cell(0);
  await page.keyboard.type('selected words');
  await page.evaluate(() => { const to = editor.state.selection.to; editor.commands.setTextSelection({ from: to - 5, to }); });
  await page.getByRole('button', { name: 'Bold', exact: true }).waitFor();
  const before = await page.evaluate(() => { editor.setEditable(false); return editor.getJSON(); });
  await dragBorder(0, 40);
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), before);
  assert.equal(await page.locator('.table-column-resize-handle:not([hidden])').count(), 0);
  await page.evaluate(() => editor.setEditable(true));
});

test('resize lines clip to the note viewport and track scrolling without a drag jump', async () => {
  await page.evaluate(() => {
    const cells = Array.from({ length: 8 }, () => '<td colwidth="150"><p>entry</p></td>').join('');
    editor.commands.setContent(`<table>${Array.from({ length: 40 }, () => `<tr>${cells}</tr>`).join('')}</table>`);
    editor.commands.setTextSelection(4);
    editor.view.focus();
  });
  await waitForEditorSelection(page);
  await page.evaluate(async () => {
    const host = editor.view.dom.parentElement;
    window.tableViewportStyle = host.style.cssText;
    host.style.height = '260px'; host.style.overflow = 'auto';
    const scrolled = new Promise(resolve => host.addEventListener('scroll', resolve, { once: true }));
    host.scrollTop = 300;
    await scrolled;
  });
  // Scroll events arrive separately from evaluation in WebKit and clear hover.
  // Drain the actual event before moving the pointer onto the next border.
  const scroll = (selector, axis, value, relative = false) => page.locator(selector).evaluate(async (element, { axis, value, relative }) => {
    const next = relative ? element[axis] + value : value;
    if (element[axis] === next) return;
    const scrolled = new Promise(resolve => element.addEventListener('scroll', resolve, { once: true }));
    element[axis] = next;
    await scrolled;
  }, { axis, value, relative });
  const resizeCell = page.locator('tr').nth(8).locator('td').nth(1);
  const box = await resizeCell.boundingBox();
  const x = box.x + box.width - 2, y = box.y + box.height / 2;
  const line = page.locator('.table-column-resize-handle');
  const visible = () => line.evaluate(line => !line.hidden);
  try {
    await page.mouse.move(x, y);
    const bounds = await page.locator('.tiptap').evaluate(root => {
      const line = document.querySelector('.table-column-resize-handle').getBoundingClientRect();
      const host = root.parentElement.getBoundingClientRect();
      return { top: line.top, bottom: line.bottom, clipTop: host.top, clipBottom: host.bottom };
    });
    assert.ok(await visible());
    assert.ok(bounds.top >= bounds.clipTop && bounds.bottom <= bounds.clipBottom, JSON.stringify(bounds));
    await page.mouse.down();
    await page.mouse.move(x + 180, y, { steps: 8 });
    assert.equal(await visible(), false, 'a border outside the wrapper has no overlay line');
    await page.keyboard.press('Escape'); await page.mouse.up();
    await page.mouse.move(x, y);
    assert.ok(await visible());
    await scroll('.tableWrapper', 'scrollLeft', 80);
    await page.waitForFunction(() => document.querySelector('.table-column-resize-handle').hidden);
    const shifted = await resizeCell.boundingBox();
    const startX = shifted.x + shifted.width - 2;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(startX + 20, y);
    await scroll('.tableWrapper', 'scrollLeft', 100, true);
    await page.waitForFunction(expected => {
      const line = document.querySelector('.table-column-resize-handle');
      return !line.hidden && Math.abs(line.getBoundingClientRect().left - expected) < 3;
    }, startX + 21);
    await page.mouse.move(startX + 30, y);
    assert.ok(Math.abs((await line.boundingBox()).x - (startX + 31)) < 3, 'the border follows the pointer after a wrapper scroll');
    await scroll('.tiptap >> xpath=..', 'scrollTop', 80, true);
    await page.waitForFunction(() => {
      const line = document.querySelector('.table-column-resize-handle').getBoundingClientRect();
      const host = document.querySelector('.tiptap').parentElement.getBoundingClientRect();
      return line.top >= host.top && line.bottom <= host.bottom;
    });
    await page.mouse.up();
    assert.ok(Math.abs(await resizeCell.evaluate(cell => cell.getBoundingClientRect().width) - 280) < 3, 'scroll offset contributes to the committed width');
    const current = await resizeCell.boundingBox();
    await page.mouse.move(current.x + current.width - 2, current.y + current.height / 2);
    assert.ok(await visible());
    await scroll('.tiptap >> xpath=..', 'scrollTop', 60, true);
    await page.waitForFunction(() => document.querySelector('.table-column-resize-handle').hidden);
    await scroll('.tiptap >> xpath=..', 'scrollTop', 300);
    await page.locator('.tableWrapper').evaluate(async wrapper => {
      const scrolled = new Promise(resolve => wrapper.addEventListener('scroll', resolve, { once: true }));
      wrapper.scrollLeft = wrapper.scrollWidth;
      await scrolled;
    });
    const last = page.locator('tr').nth(8).locator('td').last();
    const end = await last.boundingBox();
    assert.ok(await page.locator('.tiptap >> xpath=..').evaluate(host => host.scrollWidth <= host.clientWidth), 'the table buttons cannot make the note scroll sideways');
    // Let Playwright wait until the cell can receive pointer events after scrolling.
    await last.hover({ position: { x: end.width - 2, y: end.height / 2 } });
    await page.mouse.down();
    await page.mouse.move(end.x + end.width - 42, end.y + end.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.ok(Math.abs(await last.evaluate(cell => cell.getBoundingClientRect().width) - 110) < 3, 'automatic scroll clamping cannot amplify the resize');
  } finally {
    await page.keyboard.press('Escape'); await page.mouse.up();
    await page.locator('.tiptap').evaluate(root => { root.parentElement.style.cssText = window.tableViewportStyle; root.parentElement.scrollTop = 0; });
  }
});


test('right-aligned tables preview left and top drags and commit row height once', async () => {
  await insert();
  await dragBorder(2, -100, true);
  await cell(0);
  await page.getByRole('button', { name: 'Align right', exact: true }).click();
  const table = page.locator('table');
  const before = await table.boundingBox();
  await page.mouse.move(before.x - 1, before.y + 18);
  await page.mouse.down();
  await page.mouse.move(before.x - 25, before.y + 18, { steps: 5 });
  const preview = await table.boundingBox();
  assert.ok(Math.abs(preview.width - before.width - 24) < 2);
  assert.ok(Math.abs(preview.x + preview.width - before.x - before.width) < 2);
  await page.mouse.up();
  const saved = await page.evaluate(() => editor.getJSON());
  const box = await table.boundingBox();
  await page.mouse.move(box.x + 30, box.y + 1);
  await page.mouse.down();
  await page.mouse.move(box.x + 30, box.y - 19, { steps: 5 });
  assert.ok(Math.abs((await table.boundingBox()).height - box.height - 20) < 2);
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), saved);
  await page.mouse.up();
  assert.ok(Math.abs((await table.boundingBox()).height - box.height - 20) < 2);
  await page.evaluate(() => editor.commands.undo());
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), saved);
});

test('alignment persists, undoes once, pins resizing and protects old-schema replicas', async () => {
  await insert();
  await cell(0);
  assert.equal(await page.getByRole('button', { name: 'Align center', exact: true }).isDisabled(), true);
  const center = await page.evaluate(async () => (await import('/src/lib/platform.ts')).IS_APPLE ? 'Meta+Alt+Shift+Digit8' : 'Control+Alt+Shift+Digit8');
  await waitForEditorSelection(page);
  await page.keyboard.press(center);
  assert.equal(await page.evaluate(() => documentY.getXmlFragment('default').get(0).hasAttribute('alignment')), false);
  await dragBorder(2, -180, true);
  await cell(0);
  await waitForEditorSelection(page);
  await page.keyboard.press(center);
  assert.equal(await page.evaluate(() => editor.getAttributes('table').alignment), 'center');
  await page.evaluate(() => editor.commands.undo());
  await page.getByRole('button', { name: 'Align center', exact: true }).click();
  const saved = await page.evaluate(() => editor.getJSON());
  assert.equal(saved.content[0].attrs?.alignment, 'center');
  await page.evaluate(() => editor.commands.undo());
  assert.equal(await page.evaluate(() => editor.getAttributes('table').alignment), null);
  await page.evaluate(() => editor.commands.redo());
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), saved);
  const alignedBox = await page.locator('table').boundingBox();
  await dragBorder(0, 25, false, false);
  await page.keyboard.press('Escape'); await page.mouse.up();
  assert.ok(Math.abs((await page.locator('table').boundingBox()).x - alignedBox.x) < 2);
  await page.evaluate(() => {
    const remote = cloneEditor();
    editor.setEditable(false);
    remote.editor.view.dispatch(remote.editor.state.tr.setNodeMarkup(0, null, { alignment: 'right' }));
    Y.applyUpdate(documentY, Y.encodeStateAsUpdate(remote.document));
    remote.editor.destroy(); remote.document.destroy();
  });
  assert.ok(await page.locator('table').evaluate(table => Math.abs(table.getBoundingClientRect().right - table.parentElement.getBoundingClientRect().right) < 2));
  await page.evaluate(() => {
    const remote = cloneEditor();
    remote.editor.view.dispatch(remote.editor.state.tr.setNodeMarkup(0, null, { alignment: 'center' }));
    Y.applyUpdate(documentY, Y.encodeStateAsUpdate(remote.document));
    remote.editor.destroy(); remote.document.destroy();
    editor.setEditable(true);
  });
  const replicas = await page.evaluate(() => {
    const clone = cloneEditor();
    const restored = clone.editor.getJSON();
    clone.editor.destroy(); clone.document.destroy();
    const old = cloneEditor('alignment');
    old.editor.commands.insertContent('must not overwrite cells');
    const result = { restored, editable: old.editor.isEditable, bytes: Array.from(Y.encodeStateAsUpdate(old.document)), initial: old.initialBytes };
    Y.applyUpdate(documentY, Y.encodeStateAsUpdate(old.document));
    old.editor.destroy(); old.document.destroy();
    return result;
  });
  assert.deepEqual(replicas.restored, saved);
  const serialized = await page.evaluate(async () => {
    const { jsonToMarkdown } = await import('/src/lib/markdown-export.ts');
    const clone = cloneEditor();
    const clipboard = new DataTransfer();
    clipboard.setData('text/html', editor.getHTML());
    clone.editor.commands.setContent('<p></p>');
    clone.editor.view.dom.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clipboard, bubbles: true, cancelable: true }));
    const alignment = clone.editor.state.doc.firstChild.attrs.alignment;
    const markdown = jsonToMarkdown(editor.getJSON(), id => id);
    clone.editor.destroy(); clone.document.destroy();
    return { alignment, markdown };
  });
  assert.equal(serialized.alignment, 'center');
  assert.match(serialized.markdown, /\|/);
  assert.equal(replicas.editable, false);
  assert.deepEqual(replicas.bytes, replicas.initial);
  assert.deepEqual(await page.evaluate(() => editor.getJSON()), saved);
  const before = await page.locator('table').boundingBox();
  await dragBorder(0, 35, false, false);
  const during = await page.locator('table').boundingBox();
  assert.ok(Math.abs(during.x - before.x) < 2, 'alignment stays pinned during preview');
  await page.mouse.up();
  const after = await page.locator('table').boundingBox();
  assert.ok(Math.abs(after.x - before.x + 17.5) < 3, 'release centers the table');
  await cell(0);
  await page.getByRole('button', { name: 'Align left', exact: true }).click();
  assert.equal(await page.evaluate(() => documentY.getXmlFragment('default').get(0).hasAttribute('alignment')), false);
});
