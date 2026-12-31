import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { schema } from "./support/editor.mjs";
import { MoveLines } from "../src/lib/move-lines.ts";

const p = text => ({ type: "paragraph", content: [{ type: "text", text }] });
const li = (text, ...children) => ({
  type: "listItem",
  content: [p(text), ...(children.length ? [{ type: "bulletList", content: children }] : [])],
});
const note = (...items) => schema.nodeFromJSON({ type: "doc", content: [{ type: "bulletList", content: items }] });

// The outline as indented lines, so a failure reads like the note.
function lines(node, depth = -1, out = []) {
  node.forEach(child => {
    if (child.type.name === "paragraph") out.push("  ".repeat(depth) + child.textContent);
    else lines(child, child.type.name === "bulletList" ? depth + 1 : depth, out);
  });
  return out;
}

function press(doc, at, key, to = at) {
  let pos, end;
  doc.descendants((node, offset) => {
    if (node.isText && node.text === at) pos = offset + 1;
    if (node.isText && node.text === to) end = offset + 1;
  });
  let state = EditorState.create({ doc, selection: TextSelection.create(doc, pos, end) });
  const editor = { get state() { return state; }, view: { dispatch: tr => { state = state.apply(tr); } } };
  MoveLines.config.addKeyboardShortcuts()[key]({ editor });
  return lines(state.doc);
}

const tree = () => note(li("a"), li("parent", li("one", li("deep")), li("two")), li("b"));
const subtree = ["parent", "  one", "    deep", "  two"];

test("Alt-ArrowUp moves a parent with its descendants", () => {
  assert.deepEqual(press(tree(), "parent", "Alt-ArrowUp"), [...subtree, "a", "b"]);
});
test("Alt-ArrowDown moves a parent with its descendants", () => {
  assert.deepEqual(press(tree(), "parent", "Alt-ArrowDown"), ["a", "b", ...subtree]);
});
test("a child moves among its siblings", () => {
  assert.deepEqual(press(tree(), "two", "Alt-ArrowUp"), ["a", "parent", "  two", "  one", "    deep", "b"]);
  assert.deepEqual(press(tree(), "one", "Alt-ArrowDown"), ["a", "parent", "  two", "  one", "    deep", "b"]);
});
test("an ordinary bullet moves both ways", () => {
  assert.deepEqual(press(note(li("a"), li("b")), "b", "Alt-ArrowUp"), ["b", "a"]);
  assert.deepEqual(press(note(li("a"), li("b")), "a", "Alt-ArrowDown"), ["b", "a"]);
});
test("an only child does not move its parent", () => {
  const doc = () => note(li("a"), li("parent", li("only")), li("b"));
  const same = ["a", "parent", "  only", "b"];
  assert.deepEqual(press(doc(), "only", "Alt-ArrowUp"), same);
  assert.deepEqual(press(doc(), "only", "Alt-ArrowDown"), same);
});
test("an only child with its own children does not move its parent", () => {
  const doc = () => note(li("a"), li("parent", li("only", li("deep"))), li("b"));
  const same = ["a", "parent", "  only", "    deep", "b"];
  assert.deepEqual(press(doc(), "only", "Alt-ArrowUp"), same);
  assert.deepEqual(press(doc(), "only", "Alt-ArrowDown"), same);
});
test("selecting every child does not move their parent", () => {
  for (const key of ["Alt-ArrowUp", "Alt-ArrowDown"]) {
    assert.deepEqual(press(tree(), "one", key, "two"), ["a", ...subtree, "b"]);
  }
});
