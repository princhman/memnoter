import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "@tiptap/core";
import { editorExtensions } from "./support/editor.mjs";
import { getFoldedIds, getFoldedRanges, outlineFoldIds } from "../src/lib/heading-fold.ts";
import { editorState, editorOutline } from "../src/editor-host/commands.ts";

for (const action of ["toggleFold", "setFolds", "foldCurrentSection"]) {
  test(`${action} clears child focus when folding its parent moves the caret outside it`, () => {
    const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: {
      type: "doc", content: [
        { type: "heading", attrs: { level: 1, "data-toc-id": "parent" }, content: [{ type: "text", text: "Parent" }] },
        { type: "heading", attrs: { level: 2, "data-toc-id": "child" }, content: [{ type: "text", text: "Child" }] },
        { type: "paragraph", content: [{ type: "text", text: "body" }] },
      ],
    } });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    try {
      editor.commands.setTextSelection(17);
      editor.commands.showSection(8);
      assert.equal(editorState(editor).focusedSectionId, "child");
      if (action === "foldCurrentSection") editor.commands.foldCurrentSection();
      if (action === "toggleFold") editor.commands.toggleFold(0);
      else if (action === "setFolds") editor.commands.setFolds(["parent"]);
      else editor.commands.foldCurrentSection();
      assert.equal(editorState(editor).focusedSectionId, null);
      assert.ok(getFoldedIds(editor.state).includes("parent"));
      assert.equal(editorState(editor).headingId, "parent", "caret moves to the visible parent");
      assert.ok(!editorOutline(editor).some(heading => heading.id === "child"));
    } finally { editor.destroy(); }
  });
}

test("moving a line cannot split a folded heading from its hidden paragraphs", () => {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: {
    type: "doc", content: [
      { type: "heading", attrs: { level: 1, "data-toc-id": "a" }, content: [{ type: "text", text: "A" }] },
      { type: "paragraph", content: [{ type: "text", text: "secret" }] },
      { type: "heading", attrs: { level: 1, "data-toc-id": "b" }, content: [{ type: "text", text: "B" }] },
    ],
  } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  try {
    editor.commands.setTextSelection(1);
    editor.commands.setFolds(["a"]);
    const before = editor.state.doc;
    for (const [pos, key, keyCode] of [[1, "ArrowDown", 40], [12, "ArrowUp", 38]]) {
      editor.commands.setTextSelection(pos);
      assert.ok(editor.state.plugins.some(plugin => plugin.props.handleKeyDown?.(editor.view, {
        key, keyCode, altKey: true, preventDefault() {},
      })));
      assert.ok(editor.state.doc.eq(before));
      assert.deepEqual(getFoldedIds(editor.state), ["a"]);
    }
  } finally { editor.destroy(); }
});


test("opening as an outline folds root sections and reveals a section and introduction on demand", () => {
  const heading = (level, id) => ({
    type: "heading", attrs: { level, "data-toc-id": id }, content: [{ type: "text", text: id }],
  });
  const body = text => ({ type: "paragraph", content: [{ type: "text", text }] });
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: {
    type: "doc", content: [body("Introduction"), heading(1, "chapter"), body("Chapter text"),
      heading(3, "detail"), body("Detail text"), heading(1, "summary"), body("Summary text")],
  } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  try {
    assert.deepEqual(outlineFoldIds(editor.state.doc), ["chapter", "summary"]);
    editor.commands.foldToOutline();
    assert.deepEqual(editorOutline(editor).map(heading => heading.id), ["chapter", "summary"]);
    assert.deepEqual(getFoldedRanges(editor.state).map(range => range.id), ["chapter", "chapter", "summary"]);
    const firstHeading = editor.state.doc.child(0).nodeSize;
    assert.equal(editor.state.selection.$head.before(), firstHeading);
    editor.commands.toggleFold(firstHeading);
    assert.deepEqual(editorOutline(editor).map(heading => heading.id), ["chapter", "detail", "summary"]);
    assert.deepEqual(getFoldedIds(editor.state), ["summary"]);
  } finally { editor.destroy(); }
});
