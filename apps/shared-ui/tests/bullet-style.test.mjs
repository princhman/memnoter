import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import { schema } from "./support/editor.mjs";
import { BulletStyles, bulletStyle, setBulletStyle } from "../src/lib/bullet-style.ts";

const li = (text, ...children) => ({
  type: "listItem",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }, ...(children.length ? [{ type: "bulletList", content: children }] : [])],
});
const list = (...items) => ({ type: "bulletList", content: items });

function open() {
  let state = EditorState.create({ doc: schema.nodeFromJSON({ type: "doc", content: [
    list(li("First", li("Nested", li("Deep")))), { type: "paragraph" }, list(li("Second")),
  ] }) });
  const editor = { get state() { return state; }, view: { dispatch: tr => { state = state.apply(tr); } } };
  return {
    pick(text, style) {
      state.doc.descendants((node, pos) => {
        if (node.isText && node.text === text) state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos + 1)));
      });
      if (style) setBulletStyle(editor, style);
      return bulletStyle(editor);
    },
    stored() {
      const styles = [];
      state.doc.descendants(node => { if (node.type.name === "bulletList") styles.push(node.attrs.bulletStyle); });
      return styles;
    },
  };
}

test("a bullet style covers one list and its nested levels", () => {
  const note = open();
  assert.equal(note.pick("First"), "mixed");
  assert.equal(note.pick("First", "square"), "square");
  assert.equal(note.pick("Deep"), "square");
  assert.equal(note.pick("Second"), "mixed");
  assert.deepEqual(note.stored(), ["square", null, null, null]);
});

test("restyling a list replaces nested choices, and Mixed is stored only to override a parent", () => {
  const note = open();
  note.pick("Nested", "dash");
  assert.deepEqual(note.stored(), [null, "dash", null, null]);
  note.pick("First", "hollow");
  assert.deepEqual(note.stored(), ["hollow", null, null, null]);
  assert.equal(note.pick("Nested", "mixed"), "mixed");
  assert.deepEqual(note.stored(), ["hollow", "mixed", null, null]);
  note.pick("First", "mixed");
  assert.deepEqual(note.stored(), [null, null, null, null]);
});

test("pasted HTML keeps only styles the menu offers", () => {
  const { parseHTML } = BulletStyles.config.addGlobalAttributes()[0].attributes.bulletStyle;
  assert.equal(parseHTML({ getAttribute: () => "dash" }), "dash");
  assert.equal(parseHTML({ getAttribute: () => "other" }), null);
});
