import assert from "node:assert/strict";
import { test } from "node:test";
import { schema } from "./support/editor.mjs";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { reorderSections } from "../src/lib/section-order.ts";
import { extractFromDoc, extractFromYDoc } from "../src/lib/search-text.ts";

// Same node names as the editor's extensions.


const n = schema.nodes;
const text = (value, ...marks) =>
  schema.text(value, marks.map((mark) => schema.marks[mark].create()));

const doc = n.doc.create(null, [
  n.heading.create({ level: 2 }, text("Fourier  series")),
  n.paragraph.create(null, [
    text("The "),
    text("bold", "bold"),
    text("er", "bold", "italic", "highlight"),
    text(" part"),
    n.inlineMath.create(null, text("a_n")),
    text("is"),
    n.hardBreak.create(),
    text("next line"),
    n.inlineImage.create({ fileId: "inline", caption: "Spectrogram" }),
  ]),
  n.bulletList.create(null, [
    n.listItem.create(null, [n.paragraph.create(null, text("first"))]),
    n.listItem.create(null, [
      n.paragraph.create(null, text("second")),
      n.bulletList.create(null, n.listItem.create(null, n.paragraph.create(null, text("nested")))),
    ]),
  ]),
  n.paragraph.create(),
  n.image.create({ fileId: "x", caption: "Interferometer calibration" }),
  n.mathBlock.create(null, text("\\sum_{n=0}^\\infty\n  a_n \\cos(nx)")),
  n.codeBlock.create(null, text("let x = 1;\nx += 2")),
]);

const expected = {
  body: [
    "Fourier series",
    "The bolder part is next line Spectrogram",
    "first",
    "second",
    "nested",
    "Interferometer calibration",
    "let x = 1;",
    "x += 2",
  ].join("\n"),
  math: ["a_n", "\\sum_{n=0}^\\infty", "a_n \\cos(nx)"].join("\n"),
};

test("editor documents give one line per block, with math source kept apart", () => {
  assert.deepEqual(extractFromDoc(doc), expected);
});

test("a stored Yjs document gives the same text as the editor", () => {
  const source = new Y.Doc();
  prosemirrorToYXmlFragment(doc, source.getXmlFragment("default"));
  // Load it the way backfill does: from saved bytes into a fresh document.
  const loaded = new Y.Doc();
  Y.applyUpdate(loaded, Y.encodeStateAsUpdate(source));
  assert.deepEqual(extractFromYDoc(loaded), extractFromDoc(doc));
  assert.deepEqual(extractFromYDoc(loaded), expected);
});

test("stored search text follows reordered sections", t => {
  const source = new Y.Doc();
  const loaded = new Y.Doc();
  const root = source.getXmlFragment("default");
  const undo = new Y.UndoManager(root);
  t.after(() => { undo.destroy(); source.destroy(); loaded.destroy(); });
  const alpha = n.heading.create({ level: 1, "data-toc-id": "alpha" }, text("Alpha"));
  const beta = n.heading.create({ level: 1, "data-toc-id": "beta" }, text("Beta"));
  const alphaBody = n.paragraph.create(null, [text("First body"), n.inlineMath.create(null, text("a"))]);
  const betaBody = n.paragraph.create(null, [text("Second body"), n.inlineMath.create(null, text("b"))]);
  prosemirrorToYXmlFragment(n.doc.create(null, [alpha, alphaBody, beta, betaBody]), root);
  assert.equal(reorderSections(root, "beta", "alpha", "before", undo), true);
  Y.applyUpdate(loaded, Y.encodeStateAsUpdate(source));
  assert.deepEqual(extractFromYDoc(loaded), {
    body: "Beta\nSecond body\nAlpha\nFirst body", math: "b\na",
  });
});

test("an empty document extracts nothing", () => {
  assert.deepEqual(extractFromDoc(n.doc.create(null, n.paragraph.create())), { body: "", math: "" });
  assert.deepEqual(extractFromYDoc(new Y.Doc()), { body: "", math: "" });
});

test("find falls back to the source of inline formulas", async () => {
  const { findInInlineMath } = await import("../src/lib/find-request.ts");
  const note = n.doc.create(null, [
    n.paragraph.create(null, [text("see "), n.inlineMath.create(null, text("\\int_0^1"))]),
  ]);
  const found = findInInlineMath(note, ["missing", "INT_0"]);
  assert.deepEqual(found, { from: 7, to: 12 });
  assert.equal(note.textBetween(found.from, found.to), "int_0");
  assert.equal(findInInlineMath(note, ["nope"]), null);
});
