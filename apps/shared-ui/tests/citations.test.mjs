import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { Node } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { prosemirrorJSONToYDoc, yDocToProsemirrorJSON } from "@tiptap/y-tiptap";
import { noteSchema } from "../src/lib/editor-schema.ts";
import { hasUnknownContent } from "../src/lib/schema-compatibility.ts";
import { bibliographyContent, citationContent, citationRuns, parseCiteHref, quoteContent, refreshCitations } from "../src/lib/citations.ts";

const schema = noteSchema();
const reference = (id, family, year) => ({ id, csl: { type: "book", title: `${family} on things`,
  author: [{ family, given: "Ada" }], issued: { "date-parts": [[year]] } } });
const library = [reference("v", "Vaswani", 2017), reference("h", "Hinton", 2015)];

const paragraph = (...content) => ({ type: "paragraph", content });
const text = value => ({ type: "text", text: value });
function note() {
  const empty = schema.topNodeType.createAndFill();
  const citation = citationContent(empty, library, "v", "3");
  const before = schema.nodeFromJSON({ type: "doc", content: [paragraph(text("See "), citation, text("."))] });
  return schema.nodeFromJSON({ type: "doc", content: [...before.toJSON().content, bibliographyContent(before, library)] });
}
const refreshed = (doc, references) => refreshCitations(EditorState.create({ doc }), references)?.doc ?? doc;

test("a citation and a bibliography survive a Yjs round trip with nothing new to the schema", () => {
  const doc = note();
  const source = prosemirrorJSONToYDoc(schema, doc.toJSON(), "default");
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(source));
  // Only a link mark and a code block, so released builds keep both.
  assert.equal(hasUnknownContent(copy.getXmlFragment("default"), schema), false);
  const restored = Node.fromJSON(schema, yDocToProsemirrorJSON(copy, "default"));
  assert.deepEqual(restored.toJSON(), doc.toJSON());
  assert.equal(restored.child(0).textContent, "See (Vaswani, 2017, p. 3).");
  const [run] = citationRuns(restored);
  assert.deepEqual([run.id, run.locator], ["v", "3"]);
  assert.equal(restored.child(1).attrs.language, "bibliography");
  assert.equal(restored.child(1).textContent, "Vaswani, A. (2017). Vaswani on things.");
});

test("editing a reference rewrites what cites it, once", () => {
  const edited = [reference("v", "Vaswani", 2018), library[1]];
  const updated = refreshed(note(), edited);
  assert.equal(updated.child(0).textContent, "See (Vaswani, 2018, p. 3).");
  assert.equal(updated.child(1).textContent, "Vaswani, A. (2018). Vaswani on things.");
  assert.equal(parseCiteHref(citationRuns(updated)[0].href).text, "(Vaswani, 2018, p. 3)");
  assert.equal(refreshCitations(EditorState.create({ doc: updated }), edited), null);
  // A deleted reference leaves its citation as written.
  assert.equal(refreshed(note(), [library[1]]).child(0).textContent, "See (Vaswani, 2017, p. 3).");
});

test("text a released build typed against a citation is kept, and a doubled update collapses", () => {
  const citation = citationContent(schema.topNodeType.createAndFill(), library, "v", "");
  const [{ marks }] = [citation];
  const linked = value => ({ type: "text", text: value, marks });
  const doc = content => schema.nodeFromJSON({ type: "doc", content: [paragraph(linked(content))] });

  const typed = refreshed(doc(`${citation.text} and more`), library);
  assert.equal(typed.textContent, "(Vaswani, 2017) and more");
  assert.equal(citationRuns(typed)[0].content, "(Vaswani, 2017)");

  assert.equal(refreshed(doc(citation.text.repeat(2)), library).textContent, "(Vaswani, 2017)");
  // Edited by hand: no longer what the app wrote, so left alone.
  assert.equal(refreshed(doc("(Vaswani, 2O17)"), library).textContent, "(Vaswani, 2O17)");
});

test("a numbered style renumbers citations and the bibliography when one is cited earlier", () => {
  const refreshedIn = (doc, style) => refreshCitations(EditorState.create({ doc }), library, style)?.doc ?? doc;
  const ieee = refreshedIn(note(), "ieee");
  assert.equal(ieee.child(0).textContent, "See [1, p. 3].");
  assert.match(ieee.child(1).textContent, /^\[1\] A\. Vaswani/);

  const earlier = citationContent(ieee, library, "h", "", "ieee");
  const added = schema.nodeFromJSON({ type: "doc", content: [paragraph(earlier), ...ieee.toJSON().content] });
  const renumbered = refreshedIn(added, "ieee");
  assert.deepEqual(citationRuns(renumbered).map(run => run.content), ["[1]", "[2, p. 3]"]);
  assert.match(renumbered.child(2).textContent, /^\[1\] A\. Hinton[^]*\n\n\[2\] A\. Vaswani/);
  assert.equal(refreshCitations(EditorState.create({ doc: renumbered }), library, "ieee"), null);

  assert.deepEqual(citationRuns(refreshedIn(renumbered, "apa")).map(run => run.content), ["(Hinton, 2015)", "(Vaswani, 2017, p. 3)"]);
});

test("an inserted quote is an ordinary blockquote and citation, which released builds keep", () => {
  const content = quoteContent(schema.topNodeType.createAndFill(), library, "v", "First line.\nSecond line.", "3");
  const doc = schema.nodeFromJSON({ type: "doc", content: [content] });
  doc.check();
  assert.deepEqual(doc.content.content.map(node => node.type.name), ["blockquote"]);
  assert.equal(doc.child(0).childCount, 2);
  // The citation ends the last quoted paragraph.
  assert.equal(doc.child(0).child(1).textContent, "Second line. (Vaswani, 2017, p. 3)");
  assert.equal(citationRuns(doc)[0].content, "(Vaswani, 2017, p. 3)");
  assert.equal(hasUnknownContent(prosemirrorJSONToYDoc(schema, doc.toJSON(), "default").getXmlFragment("default"), schema), false);
});
