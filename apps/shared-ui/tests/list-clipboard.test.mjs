import assert from "node:assert/strict";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { AllSelection, EditorState, TextSelection } from "@tiptap/pm/state";
import { listClipboardText } from "../src/lib/list-clipboard.ts";

const schema = getSchema([StarterKit]);
const p = text => schema.node("paragraph", null, schema.text(text));
const item = (text, ...children) => schema.node("listItem", null, [p(text), ...children]);
const doc = schema.node("doc", null, [
  p("Jamie:"),
  schema.node("orderedList", { start: 3 }, [
    item("Demo", schema.node("orderedList", null, [item("Click"), item("Hide")])),
    item("Questions"),
  ]),
  p("Next:"),
  schema.node("bulletList", null, [item("Done")]),
]);
const copy = (selection, slice = selection.content()) => listClipboardText(EditorState.create({ doc, selection }), slice);

test("plain text keeps nested numbering and one line per paragraph", () => {
  assert.equal(copy(new AllSelection(doc)), "Jamie:\n3. Demo\n  1. Click\n  2. Hide\n4. Questions\nNext:\n- Done");
});

test("copying part of an item defers to normal text copy", () => {
  assert.equal(copy(TextSelection.create(doc, 12, 14)), "");
});

test("a drag outside the selected list defers to the normal serializer", () => {
  assert.equal(copy(new AllSelection(doc), doc.slice(0, doc.firstChild.nodeSize)), "");
});
