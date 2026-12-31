import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "@tiptap/core";
import { joinBackward } from "@tiptap/pm/commands";
import StarterKit from "@tiptap/starter-kit";
import { Flashcards } from "../src/lib/flashcards.ts";
import { clozeContextChoices, extractCards } from "../src/lib/cards.ts";
import { setClozeContext } from "../src/lib/cloze-context.ts";

function editorFor(content) {
  const editor = new Editor({ element: null, extensions: [StarterKit, Flashcards], content: { type: "doc", content } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  return editor;
}
const paragraph = (text, attrs) => ({ type: "paragraph", attrs, content: [{ type: "text", text }] });
const bullets = (...texts) => ({ type: "bulletList", content: texts.map((text) => ({ type: "listItem", content: [paragraph(text)] })) });
const posOf = (editor, start) => {
  let found;
  editor.state.doc.descendants((node, pos) => { if (node.isTextblock && node.textContent.startsWith(start)) found = pos; });
  return found;
};

// One line per block of the first card's front.
const front = (editor) => {
  const face = extractCards(editor.state.doc)[0].front;
  return face.some((segment) => segment.type === "block") ? face.map((block) => visible([block])) : [visible(face)];
};

function withContext() {
  const editor = editorFor([
    paragraph("Capital is {{Paris}}.", { cardId: "card" }),
    bullets("First fact", "Second fact"),
  ]);
  assert.deepEqual(front(editor), ["Capital is […]."]);
  const tr = editor.state.tr;
  assert.equal(setClozeContext(tr, "card:c1", [posOf(editor, "Second")]), true);
  editor.view.dispatch(tr);
  return editor;
}

test("A cloze shows only its block until context is chosen, and follows edits to it", () => {
  const editor = withContext();
  try {
    assert.deepEqual(front(editor), ["Capital is […].", "Second fact"]);
    assert.equal(extractCards(editor.state.doc)[0].id, "card:c1");
    assert.deepEqual(clozeContextChoices(editor.state.doc, "card:c1").map(({ fixed, chosen }) => [fixed, chosen]),
      [[true, false], [false, false], [false, true]]);
    editor.view.dispatch(editor.state.tr.insertText("Edited ", posOf(editor, "Second") + 1));
    assert.deepEqual(front(editor), ["Capital is […].", "Edited Second fact"]);
    editor.commands.undo();
    const off = editor.state.tr;
    setClozeContext(off, "card:c1", []);
    editor.view.dispatch(off);
    assert.equal(editor.state.doc.firstChild.attrs.clozeContext, null);
    assert.deepEqual(front(editor), ["Capital is […]."]);
  } finally {
    editor.destroy();
  }
});

test("Context survives a split before the cloze and a join of the chosen block", () => {
  const editor = withContext();
  try {
    editor.commands.setTextSelection(1);
    editor.commands.splitBlock();
    assert.deepEqual(front(editor), ["Capital is […].", "Second fact"]);
    editor.commands.setTextSelection(posOf(editor, "Second") + 1);
    joinBackward(editor.state, (tr) => editor.view.dispatch(tr));
    joinBackward(editor.state, (tr) => editor.view.dispatch(tr));
    assert.match(front(editor).at(-1), /Second fact/);
    assert.equal(front(editor).length, 2);
  } finally {
    editor.destroy();
  }
});

test("A deleted context block is left out and undo brings it back", () => {
  const editor = withContext();
  try {
    const pos = posOf(editor, "Second");
    editor.commands.deleteRange({ from: pos + 1, to: pos + 1 + "Second fact".length });
    assert.deepEqual(front(editor), ["Capital is […]."]);
    editor.commands.undo();
    assert.deepEqual(front(editor), ["Capital is […].", "Second fact"]);
  } finally {
    editor.destroy();
  }
});

const cardsById = (editor) => Object.fromEntries(extractCards(editor.state.doc).map((card) => [card.id, card]));
// What a face shows before anything is clicked: hidden clozes and blanks are closed.
const visible = (face) => face.map((segment) => segment.type === "block" || segment.type === "cloze" ? visible(segment.children)
  : segment.type === "text" ? segment.text : "[…]").join("");
const choose = (editor, cardId, ...starts) => {
  const tr = editor.state.tr;
  assert.equal(setClozeContext(tr, cardId, starts.map((start) => posOf(editor, start))), true);
  editor.view.dispatch(tr);
};

test("Clozes in chosen context stay hidden on the front and show on the back", () => {
  const editor = editorFor([
    paragraph("Capital is {{Paris}}.", { cardId: "card" }),
    paragraph("Its river runs through {{Paris}}."),
  ]);
  try {
    choose(editor, "card:c1", "Its river");
    const card = cardsById(editor)["card:c1"];
    assert.doesNotMatch(card.front.map((block) => visible([block])).join("\n"), /Paris/);
    assert.equal(card.back.map((block) => visible([block])).join("\n"), "Capital is Paris.\nIts river runs through Paris.");
  } finally {
    editor.destroy();
  }
});

// The chosen text is shown as written: nothing hides a plain repeat of the answer.
test("A plain repeat of the answer in chosen context shows on the front", () => {
  const editor = editorFor([paragraph("Capital is {{Paris}}.", { cardId: "card" }), paragraph("Paris has a river.")]);
  try {
    choose(editor, "card:c1", "Paris has");
    assert.match(visible(cardsById(editor)["card:c1"].front), /Paris has a river/);
  } finally {
    editor.destroy();
  }
});

test("Clozes of one paragraph keep their own context", () => {
  const editor = editorFor([
    paragraph("{{Paris}} is in {{France}}.", { cardId: "card" }),
    paragraph("City fact"),
    paragraph("Country fact"),
  ]);
  try {
    choose(editor, "card:c1", "City");
    choose(editor, "card:c2", "Country");
    let cards = cardsById(editor);
    assert.deepEqual([cards["card:c1"], cards["card:c2"]].map(({ front }) => front.map((block) => visible([block])).slice(1)),
      [["City fact"], ["Country fact"]]);
    choose(editor, "card:c1");
    cards = cardsById(editor);
    assert.equal(visible(cards["card:c1"].front), "[…] is in […].");
    assert.equal(visible(cards["card:c2"].front.slice(1)), "Country fact");
  } finally {
    editor.destroy();
  }
});

test("Context stays with its cloze and blocks through edits around them", () => {
  const editor = editorFor([
    paragraph("Capital is {{Paris}}.", { cardId: "card" }),
    paragraph("Chosen fact"),
    paragraph("Last line"),
  ]);
  const shown = () => cardsById(editor)["card:c1"].front.map((block) => visible([block]));
  try {
    choose(editor, "card:c1", "Chosen");
    // A new cloze before the old one must not take its context.
    editor.commands.setTextSelection({ from: 1, to: 8 });
    assert.equal(editor.commands.makeCloze(), true);
    assert.deepEqual(shown(), ["[…] is […].", "Chosen fact"]);
    assert.equal(extractCards(editor.state.doc).filter(({ front }) => front.some((segment) => segment.type === "block")).length, 1);
    // Editing the answer.
    editor.view.dispatch(editor.state.tr.insertText("Old ", editor.state.doc.firstChild.textContent.indexOf("Paris") + 1));
    assert.deepEqual(shown(), ["[…] is […].", "Chosen fact"]);
    // Enter at the start of the chosen block, then at the end of it.
    editor.commands.setTextSelection(posOf(editor, "Chosen") + 1);
    editor.commands.splitBlock();
    assert.deepEqual(shown(), ["[…] is […].", "Chosen fact"]);
    editor.commands.setTextSelection(posOf(editor, "Chosen") + 1 + "Chosen fact".length);
    editor.commands.splitBlock();
    editor.view.dispatch(editor.state.tr.insertText("New sibling"));
    assert.deepEqual(shown(), ["[…] is […].", "Chosen fact"]);
    // Moving the chosen block to the end of the note.
    const pos = posOf(editor, "Chosen");
    const node = editor.state.doc.nodeAt(pos);
    const tr = editor.state.tr.delete(pos, pos + node.nodeSize);
    editor.view.dispatch(tr.insert(tr.doc.content.size, node));
    assert.deepEqual(shown(), ["[…] is […].", "Chosen fact"]);
  } finally {
    editor.destroy();
  }
});

test("Choices survive the note's JSON round trip", () => {
  const editor = withContext();
  const copy = editorFor(editor.getJSON().content);
  try {
    assert.deepEqual(extractCards(copy.state.doc), extractCards(editor.state.doc));
  } finally {
    editor.destroy();
    copy.destroy();
  }
});

test("Each cloze card is found at the caret, and joined clozes are one card", () => {
  const opened = [];
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, Flashcards.configure({ onEditContext: (_, cardId) => opened.push(cardId) })],
    content: { type: "doc", content: [paragraph("{{Paris}} is in {{France}}.", { cardId: "card" })] },
  });
  try {
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    for (const at of [4, 20]) {
      editor.commands.setTextSelection(at);
      editor.commands.editClozeContext();
    }
    editor.commands.setTextSelection({ from: 1, to: 26 });
    editor.commands.joinClozes();
    editor.commands.setTextSelection(20);
    editor.commands.editClozeContext();
    assert.deepEqual(opened, ["card:c1", "card:c2", "card:c1"]);
  } finally {
    editor.destroy();
  }
});
