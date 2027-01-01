// Chosen context through moves, joins and splits, with the app's own schema and
// keyboard shortcuts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "@tiptap/core";
import { joinBackward } from "@tiptap/pm/commands";
import { TextSelection } from "@tiptap/pm/state";
import { extractCards } from "../src/lib/cards.ts";
import { setClozeContext } from "../src/lib/cloze-context.ts";
import { editorExtensions } from "./support/editor.mjs";

// Without a DOM, keyboard shortcuts only need the event's fields.
globalThis.KeyboardEvent ??= class {
  constructor(type, init) { Object.assign(this, { type, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false }, init); }
  preventDefault() {}
};

const text = (value) => ({ type: "text", text: value });
const math = (tex) => ({ type: "inlineMath", content: [text(tex)] });
const paragraph = (value, cardId) => ({ type: "paragraph", attrs: cardId ? { cardId } : {},
  content: Array.isArray(value) ? value : [text(value)] });
const bullets = (...items) => ({ type: "bulletList", content: items.map((item) => ({ type: "listItem", content: [item] })) });

function editorFor(...content) {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: { type: "doc", content } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}
const posOf = (editor, start) => {
  let found;
  editor.state.doc.descendants((node, pos) => { if (found === undefined && node.isTextblock && node.textContent.startsWith(start)) found = pos; });
  return found;
};
const choose = (editor, cardId, ...starts) => {
  const tr = editor.state.tr;
  assert.equal(setClozeContext(tr, cardId, starts.map((start) => posOf(editor, start))), true);
  editor.view.dispatch(tr);
};
const said = (face) => face.map((segment) => segment.type === "block" || segment.type === "cloze" ? said(segment.children)
  : segment.type === "text" ? segment.text : segment.type === "math" ? `$${segment.tex}$` : "[…]").join("");
// The blocks each cloze card shows on its front.
const fronts = (editor) => Object.fromEntries(extractCards(editor.state.doc).map(({ id, front }) =>
  [id, front.some(({ type }) => type === "block") ? front.map((block) => said([block])) : [said(front)]]));
const select = (editor, from, to = from) => editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
// Runs the app's keymaps for a shortcut, as a mounted view would.
function press(editor, shortcut) {
  const parts = shortcut.split("-");
  const event = new KeyboardEvent("keydown", { key: parts.pop(), altKey: parts.includes("Alt"), keyCode: 0 });
  const view = {
    get state() { return editor.state; },
    dispatch: (tr) => editor.view.dispatch(tr),
    endOfTextblock: () => editor.state.selection.$from.parentOffset === 0,
  };
  assert.ok(editor.state.plugins.some((plugin) => plugin.props.handleKeyDown?.call(plugin, view, event)), `${shortcut} did nothing`);
}

const moving = () => {
  const editor = editorFor(
    paragraph("{{Paris}} is a city.", "one"), paragraph("{{Rome}} is a city.", "two"),
    bullets(paragraph("{{Oslo}} is cold.", "oslo"), paragraph("{{Cairo}} is warm.", "cairo")),
    paragraph("Fact A"), paragraph("Fact B"));
  choose(editor, "one:c1", "Fact A");
  choose(editor, "two:c1", "Fact B");
  choose(editor, "oslo:c1", "Fact A");
  choose(editor, "cairo:c1", "Fact B");
  return editor;
};
const order = (editor) => editor.state.doc.content.content.map((node) => node.type.name === "bulletList" ? "list" : node.textContent);

for (const [name, run] of [
  ["a paragraph down past a list", (editor) => { select(editor, posOf(editor, "{{Rome") + 2); press(editor, "Alt-ArrowDown"); }],
  ["two paragraphs down past a list", (editor) => { select(editor, posOf(editor, "{{Paris") + 2, posOf(editor, "{{Rome") + 4); press(editor, "Alt-ArrowDown"); }],
  ["the paragraph after a list up past it", (editor) => { select(editor, posOf(editor, "Fact A") + 2); press(editor, "Alt-ArrowUp"); }],
  ["a list item past its neighbour", (editor) => { select(editor, posOf(editor, "{{Oslo") + 2); press(editor, "Alt-ArrowDown"); }],
  ["a paragraph down and up again", (editor) => { select(editor, posOf(editor, "{{Rome") + 2); press(editor, "Alt-ArrowDown"); press(editor, "Alt-ArrowUp"); }],
]) {
  test(`Moving ${name} keeps every cloze's context`, () => {
    const editor = moving();
    try {
      const before = fronts(editor);
      const start = order(editor).join();
      const listed = editor.state.doc.child(2).textContent;
      run(editor);
      if (!name.includes("again")) assert.ok(order(editor).join() !== start || editor.state.doc.child(2).textContent !== listed, "nothing moved");
      const after = fronts(editor);
      // Blocks show in note order, so compare what each card shows.
      for (const id of Object.keys(before)) assert.deepEqual([...after[id]].sort(), [...before[id]].sort(), id);
    } finally {
      editor.destroy();
    }
  });
}

const formulas = {
  ending: [text("Energy "), math("E=mc^2")],
  starting: [math("E=mc^2"), text(" is energy")],
  "of only a formula": [math("E=mc^2")],
};
for (const [name, content] of Object.entries(formulas)) {
  test(`Joining a chosen block ${name} to the one above keeps it`, () => {
    const editor = editorFor(paragraph("Capital is {{Paris}}.", "card"), paragraph("Above"), paragraph(content));
    try {
      const chosen = posOf(editor, editor.state.doc.lastChild.textContent);
      const tr = editor.state.tr;
      setClozeContext(tr, "card:c1", [chosen]);
      editor.view.dispatch(tr);
      select(editor, chosen + 1);
      assert.equal(joinBackward(editor.state, (tr) => editor.view.dispatch(tr)), true);
      assert.equal(editor.state.doc.childCount, 2);
      assert.match(fronts(editor)["card:c1"][1], /^Above.*\$E=mc\^2\$/);
    } finally {
      editor.destroy();
    }
  });
}

test("Enter before a chosen formula block, and at the end of a cloze block, keep context in place", () => {
  const editor = editorFor(paragraph("Capital is {{Paris}}.", "card"), paragraph(formulas["of only a formula"]));
  try {
    const tr = editor.state.tr;
    setClozeContext(tr, "card:c1", [editor.state.doc.firstChild.nodeSize]);
    editor.view.dispatch(tr);
    select(editor, editor.state.doc.firstChild.nodeSize + 1);
    editor.commands.splitBlock();
    assert.deepEqual(fronts(editor)["card:c1"], ["Capital is […].", "$E=mc^2$"]);
    select(editor, editor.state.doc.firstChild.nodeSize - 1);
    editor.commands.splitBlock();
    assert.equal(editor.state.doc.child(1).attrs.clozeContext, null);
    assert.deepEqual(fronts(editor)["card:c1"], ["Capital is […].", "$E=mc^2$"]);
  } finally {
    editor.destroy();
  }
});

// Text dropped or pasted into the middle of a cloze block is not split off it.
test("Blocks put inside a split cloze block keep their own context", () => {
  const editor = editorFor(paragraph("{{Paris}} before after", "one"), paragraph("{{Rome}} is a city.", "two"), paragraph("Fact"));
  try {
    choose(editor, "one:c1", "Fact");
    choose(editor, "two:c1", "Fact");
    const from = posOf(editor, "{{Rome");
    const moved = editor.state.doc.nodeAt(from);
    const tr = editor.state.tr.delete(from, from + moved.nodeSize);
    const at = tr.doc.firstChild.textContent.indexOf("after") + 1;
    tr.split(at).insert(at + 1, moved);
    editor.view.dispatch(tr);
    assert.deepEqual(fronts(editor)["two:c1"], ["[…] is a city.", "Fact"]);
    assert.deepEqual(fronts(editor)["one:c1"], ["[…] before ", "Fact"]);
  } finally {
    editor.destroy();
  }
});
