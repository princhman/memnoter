import assert from "node:assert/strict";
import { test } from "node:test";
import { Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { initProseMirrorDoc, ProsemirrorBinding, prosemirrorToYDoc, updateYFragment, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { legacySectionId, orderedBlocks, orderedNoteJSON, reorderSections, writeOrderedBlocks } from "../src/lib/section-order.ts";
import { outline } from "../src/lib/outline.ts";

const schema = new Schema({ nodes: {
  doc: { content: "block*" },
  heading: { group: "block", content: "text*", attrs: { level: {}, "data-toc-id": { default: null } } },
  paragraph: { group: "block", content: "text*" },
  blockquote: { group: "block", content: "block*" },
  text: {},
} });
const h = (level, title, id = null) => schema.nodes.heading.create({ level, "data-toc-id": id }, title ? schema.text(title) : null);
const p = () => schema.nodes.paragraph.create();

test("sections end at the next peer or ancestor, including skipped levels and empty titles", () => {
  const nodes = [p(), h(1, "  Root  ", "root"), h(3, "  "), p(), h(2, "Child"), h(1, "Next")];
  const doc = schema.nodes.doc.create(null, nodes);
  const positions = []; doc.forEach((_, pos) => positions.push(pos));
  const headings = outline(doc);
  assert.deepEqual(headings.map(({ pos, level, end, id, title, ancestors }) => ({
    pos, level, end, id, title, ancestors: ancestors.map(h => h.title),
  })), [
    { pos: positions[1], level: 1, end: positions[5], id: "root", title: "Root", ancestors: [] },
    { pos: positions[2], level: 3, end: positions[4], id: null, title: "Untitled section", ancestors: ["Root"] },
    { pos: positions[4], level: 2, end: positions[5], id: null, title: "Child", ancestors: ["Root"] },
    { pos: positions[5], level: 1, end: doc.content.size, id: null, title: "Next", ancestors: [] },
  ]);
});

test("nested headings do not create note sections and edits refresh titles and ranges", () => {
  const nested = schema.nodes.blockquote.create(null, [h(1, "Local"), p()]);
  const doc = schema.nodes.doc.create(null, [h(2, "Outer"), nested, p()]);
  assert.deepEqual(outline(doc).map(h => [h.title, h.end]), [["Outer", doc.content.size]]);
  const edited = schema.nodes.doc.create(null, [h(2, "Changed"), nested, h(1, "Peer")]);
  assert.deepEqual(outline(edited).map(h => h.title), ["Changed", "Peer"]);
  assert.equal(outline(doc)[0].title, "Outer");
  assert.deepEqual(outline(schema.nodes.doc.create()).map(h => h.title), []);
});

const heading = (id, title = id) => schema.nodes.heading.create({ level: 1, "data-toc-id": id }, schema.text(title));
const paragraph = text => schema.nodes.paragraph.create(null, schema.text(text));
const document = blocks => schema.nodes.doc.create(null, blocks);
const blocks = node => Array.from({ length: node.childCount }, (_, i) => node.child(i));
const contents = node => blocks(node).map(block => [block.type.name, block.textContent]);
const note = doc => doc.getXmlFragment("default");
const position = (doc, index) => blocks(doc).slice(0, index).reduce((pos, node) => pos + node.nodeSize, 0);
const transaction = doc => EditorState.create({ doc }).tr;
const decode = doc => initProseMirrorDoc(note(doc), schema);
const physical = doc => decode(doc).doc;
const snapshot = doc => Y.encodeStateAsUpdate(doc);
function replica(update, clientID) {
  const doc = new Y.Doc();
  if (clientID !== undefined) doc.clientID = clientID;
  if (update) Y.applyUpdate(doc, update);
  return doc;
}
function write(doc, edit) {
  const { doc: before, meta } = decode(doc);
  const after = edit(transaction(before)).doc;
  updateYFragment(doc, note(doc), after, meta);
}
function deleteBlock(tr, index) {
  return tr.delete(position(tr.doc, index), position(tr.doc, index + 1));
}
function seed(t, { betaBody = true, ordered = true } = {}) {
  const source = prosemirrorToYDoc(document([
    heading("Alpha"), paragraph("alpha body"),
    heading("Beta"), ...(betaBody ? [paragraph("beta body")] : []),
    heading("Gamma"), paragraph("gamma body"),
    heading("Delta"), paragraph("delta body"),
  ]), "default");
  t.after(() => source.destroy());
  if (ordered) {
    const undo = new Y.UndoManager(note(source));
    reorderSections(note(source), "Beta", "Alpha", "before", undo);
    reorderSections(note(source), "Delta", "Alpha", "before", undo);
    undo.destroy();
  }
  return source;
}
function project(doc, meta = decode(doc).meta) {
  const ordered = orderedBlocks(note(doc));
  return ordered ? document(ordered.map(block => meta.mapping.get(block))) : physical(doc);
}
function writeVisible(doc, edit) {
  const { meta } = decode(doc);
  const binding = new ProsemirrorBinding(note(doc), meta.mapping);
  const tr = edit(transaction(project(doc, meta)));
  doc.transact(() => assert.equal(writeOrderedBlocks(binding, tr.doc, [tr]), true), ySyncPluginKey);
}

function exchange(t, base, left, right) {
  const vector = Y.encodeStateVector(base);
  const leftUpdate = Y.encodeStateAsUpdate(left, vector);
  const rightUpdate = Y.encodeStateAsUpdate(right, vector);
  Y.applyUpdate(left, rightUpdate);
  Y.applyUpdate(right, leftUpdate);
  const reopened = replica(snapshot(left));
  t.after(() => reopened.destroy());
  assert.deepEqual(Y.encodeStateVector(left), Y.encodeStateVector(right));
  return [left, right, reopened];
}
const append = (tr, block, text) => tr.insertText(text, position(tr.doc, block + 1) - 1);
function splitHeading(tr, index, offset) {
  const from = position(tr.doc, index) + 1 + offset;
  const original = tr.doc.child(index);
  return tr.split(from, 1, [{ type: original.type, attrs: { ...original.attrs, "data-toc-id": "Beta split" } }]);
}
const pastedBlocks = () => [heading("Pasted"), paragraph("pasted body")];
function pasteAcrossHeading(tr, left, right) {
  return tr.replaceWith(position(tr.doc, left), position(tr.doc, right + 1), pastedBlocks());
}
const structuralEdits = [
  { name: "delete first visible heading", visible: tr => deleteBlock(tr, 0) },
  { name: "delete a later visible heading", visible: tr => deleteBlock(tr, 4) },
  { name: "merge visible headings", betaBody: false, visible: tr => tr.join(position(tr.doc, 1)) },
  { name: "split a heading", visible: tr => splitHeading(tr, 0, 2) },
  { name: "paste across a visible heading boundary", visible: tr => pasteAcrossHeading(tr, 1, 2) },
];

for (const scenario of structuralEdits) {
  test(`structural edit and undo/redo with stable boundaries: ${scenario.name}`, t => {
    const base = seed(t, scenario);
    const before = project(base);
    const expected = scenario.visible(transaction(before)).doc;
    const writer = replica(snapshot(base));
    const peer = replica(snapshot(base));
    const undo = new Y.UndoManager(note(writer), { trackedOrigins: new Set([ySyncPluginKey]) });
    t.after(() => { undo.destroy(); writer.destroy(); peer.destroy(); });
    for (const [name, edit, target] of [
      ["edit", () => writeVisible(writer, scenario.visible), expected],
      ["undo", () => undo.undo(), before],
      ["redo", () => undo.redo(), expected],
    ]) {
      edit();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(writer, Y.encodeStateVector(peer)));
      const reopened = replica(snapshot(peer));
      t.after(() => reopened.destroy());
      for (const doc of [writer, peer, reopened]) {
        assert.deepEqual(contents(project(doc)), contents(target), name);
      }
    }
  });
  test(`concurrent structural edit and append: ${scenario.name}`, t => {
    const base = seed(t, scenario);
    const writer = replica(snapshot(base));
    const peer = replica(snapshot(base));
    t.after(() => { writer.destroy(); peer.destroy(); });
    const before = project(base);
    const deltaBody = scenario.betaBody === false ? 2 : 3;
    const edited = scenario.visible(transaction(append(transaction(before), deltaBody, "!").doc)).doc;
    writeVisible(writer, scenario.visible);
    write(peer, tr => append(tr, tr.doc.childCount - 1, "!"));
    for (const doc of exchange(t, base, writer, peer)) {
      assert.deepEqual(contents(project(doc)), contents(edited));
    }
  });
  test(`concurrent structural edit and deletion of an independent heading: ${scenario.name}`, t => {
    const base = seed(t, scenario);
    const writer = replica(snapshot(base));
    const peer = replica(snapshot(base));
    t.after(() => { writer.destroy(); peer.destroy(); });
    const deleteGamma = tr => deleteBlock(tr, blocks(tr.doc).findIndex(node => node.attrs["data-toc-id"] === "Gamma"));
    const afterEdit = scenario.visible(transaction(project(base))).doc;
    const expected = deleteGamma(transaction(afterEdit)).doc;
    writeVisible(writer, scenario.visible);
    write(peer, deleteGamma);
    for (const doc of exchange(t, base, writer, peer)) {
      assert.deepEqual(contents(project(doc)), contents(expected));
    }
  });
}

test("typing before the orphaned first body stays in the displayed introduction after reopen", t => {
  const doc = seed(t);
  writeVisible(doc, tr => deleteBlock(tr, 0));
  const before = project(doc);
  const splitIntro = tr => tr.split(1);
  writeVisible(doc, splitIntro);
  const reopened = replica(snapshot(doc));
  t.after(() => reopened.destroy());
  assert.deepEqual(contents(project(reopened)), contents(splitIntro(transaction(before)).doc));
});

test("an offline heading deletion leaves its edited body under the displayed predecessor after a move", t => {
  const base = seed(t, { ordered: false });
  const mover = replica(snapshot(base));
  const offline = replica(snapshot(base));
  const undo = new Y.UndoManager(note(mover));
  t.after(() => { undo.destroy(); mover.destroy(); offline.destroy(); });
  assert.equal(reorderSections(note(mover), "Beta", "Gamma", "after", undo), true);
  write(offline, tr => deleteBlock(append(tr, 3, " OFFLINE"), 2));
  for (const doc of exchange(t, base, mover, offline)) {
    assert.deepEqual(contents(project(doc)), [
      ["heading", "Alpha"], ["paragraph", "alpha body"],
      ["heading", "Gamma"], ["paragraph", "gamma body"], ["paragraph", "beta body OFFLINE"],
      ["heading", "Delta"], ["paragraph", "delta body"],
    ]);
    assert.deepEqual(contents(physical(doc)), [
      ["heading", "Alpha"], ["paragraph", "alpha body"], ["paragraph", "beta body OFFLINE"],
      ["heading", "Gamma"], ["paragraph", "gamma body"], ["heading", "Delta"], ["paragraph", "delta body"],
    ]);
  }
});

test("deleting the first displayed heading offline and moving it last assigns its text to the last surviving section", t => {
  const base = seed(t);
  const mover = replica(snapshot(base));
  const offline = replica(snapshot(base));
  const undo = new Y.UndoManager(note(mover));
  t.after(() => { undo.destroy(); mover.destroy(); offline.destroy(); });
  assert.equal(reorderSections(note(mover), "Beta", "Gamma", "after", undo), true);
  writeVisible(offline, tr => deleteBlock(append(tr, 1, " OFFLINE"), 0));
  assert.equal(project(offline).firstChild.textContent, "beta body OFFLINE");
  for (const doc of exchange(t, base, mover, offline)) {
    assert.deepEqual(contents(project(doc)), [
      ["heading", "Delta"], ["paragraph", "delta body"],
      ["heading", "Alpha"], ["paragraph", "alpha body"],
      ["heading", "Gamma"], ["paragraph", "gamma body"], ["paragraph", "beta body OFFLINE"],
    ]);
  }
});

test("an XML-only peer can add a heading and remove a stored heading", t => {
  const source = seed(t);
  const peer = replica(snapshot(source));
  t.after(() => peer.destroy());
  const root = note(peer);
  peer.transact(() => {
    root.delete(4, 1);
    root.insert(3, [xmlBlock("heading", "New")]);
  });
  for (const doc of exchange(t, source, source, peer)) {
    assert.deepEqual(contents(project(doc)), [
      ["heading", "Beta"], ["heading", "New"], ["paragraph", "beta body"],
      ["heading", "Delta"], ["paragraph", "delta body"],
      ["heading", "Alpha"], ["paragraph", "alpha body"], ["paragraph", "gamma body"],
    ]);
  }
});

test("an ID-less heading stays in its own section and retains its place when given an ID", t => {
  const doc = prosemirrorToYDoc(document([
    heading("Alpha"), paragraph("alpha body"),
    heading(null, "Legacy"), paragraph("legacy body"),
    heading("Beta"), paragraph("beta body"),
  ]), "default");
  const root = note(doc);
  const undo = new Y.UndoManager(root);
  t.after(() => { undo.destroy(); doc.destroy(); });
  const legacy = legacySectionId(Y.createRelativePositionFromTypeIndex(root, 2).item);
  assert.equal(reorderSections(root, "Alpha", "Beta", "after", undo), true);
  assert.deepEqual(project(doc).content.content.map(node => node.textContent),
    ["Legacy", "legacy body", "Beta", "beta body", "Alpha", "alpha body"]);
  assert.equal(reorderSections(root, legacy, "Beta", "after", undo), true);
  root.get(2).setAttribute("data-toc-id", "resolved");
  assert.deepEqual(project(doc).content.content.map(node => node.textContent),
    ["Beta", "beta body", "Legacy", "legacy body", "Alpha", "alpha body"]);
  assert.equal(reorderSections(root, "resolved", "Alpha", "after", undo), true);
  assert.deepEqual(outline(project(doc)).map(h => h.id), ["Beta", "Alpha", "resolved"]);
});

test("a real reorder changes only the map and has an isolated undo and redo", t => {
  const source = seed(t, { ordered: false });
  const root = note(source);
  const undo = new Y.UndoManager(root, { trackedOrigins: new Set([ySyncPluginKey]) });
  t.after(() => undo.destroy());
  const original = root.toArray();
  assert.equal(reorderSections(root, "Beta", "Alpha", "after", undo), false);
  assert.equal(source.share.has("sectionOrder"), false);
  write(source, tr => append(tr, 1, "!"));
  assert.equal(reorderSections(root, "Beta", "Delta", "after", undo), true);
  assert.deepEqual(root.toArray(), original);
  assert.deepEqual(outline(project(source)).map(h => h.id), ["Alpha", "Gamma", "Delta", "Beta"]);
  undo.undo();
  assert.deepEqual(outline(project(source)).map(h => h.id), ["Alpha", "Beta", "Gamma", "Delta"]);
  assert.equal(project(source).child(1).textContent, "alpha body!");
  undo.redo();
  assert.deepEqual(outline(project(source)).map(h => h.id), ["Alpha", "Gamma", "Delta", "Beta"]);
});

function xmlBlock(kind, text) {
  const node = new Y.XmlElement(kind);
  if (kind === "heading") {
    node.setAttribute("level", 1);
    node.setAttribute("data-toc-id", text);
  }
  const body = new Y.XmlText();
  body.insert(0, text);
  node.insert(0, [body]);
  return node;
}

const names = ["First", "Second", "Third", "Fourth", "Fifth", "Sixth"];

function matrixNote(chapters, clientID) {
  const doc = replica(null, clientID);
  note(doc).insert(0, chapters.flatMap(({ name, blocks }) => [
    xmlBlock("heading", name),
    ...Array.from({ length: blocks - 1 }, (_, i) => xmlBlock("paragraph", `${name} body ${i + 1}`)),
  ]));
  return doc;
}

function updateFrom(doc, baseDoc) {
  return Y.encodeStateAsUpdate(doc, Y.encodeStateVector(baseDoc));
}

function merge(base, ...updates) {
  const result = new Y.Doc();
  Y.applyUpdate(result, base);
  updates.forEach(update => Y.applyUpdate(result, update));
  const resultContents = orderedNoteJSON(result).content.map(node => node.content?.map(node => node.text).join(""));
  result.destroy();
  return resultContents;
}

test("128 offline edit deliveries preserve ownership, text and section order", t => {
  const counts = { scenarios: 0, targetAppendUnderWrongHeading: 0, movedChapterWithMissingTextEdits: 0, divergentDeliveries: 0 };
  for (let sample = 1; sample <= 32; sample++) {
    let state = sample;
    const random = n => {
      state = (1664525 * state + 1013904223) >>> 0;
      return (state >>> 8) % n;
    };
    let start = 0;
    const chapters = names.slice(0, 3 + random(4)).map(name => {
      const blocks = 2 + random(4);
      const chapter = { name, blocks, start };
      start += blocks;
      return chapter;
    });
    const initial = matrixNote(chapters, 1);
    const base = Y.encodeStateAsUpdate(initial);
    const from = random(chapters.length - 1);
    const to = from + 1 + random(chapters.length - from - 1);
    const reorderClient = 100_000 + random(100_000);
    const mover = replica(base, reorderClient);
    const undo = new Y.UndoManager(note(mover));
    assert.equal(reorderSections(note(mover), chapters[from].name, chapters[to].name, "after", undo), true);
    undo.destroy();
    const move = updateFrom(mover, initial);

    const peerIDs = [reorderClient - 1 - random(90000), reorderClient + 1 + random(100000)];
    const peers = peerIDs.map((id, peerIndex) => {
      const peer = replica(base, id);
      const root = note(peer);
      for (const chapter of [...chapters].reverse()) {
        for (let i = chapter.start; i < chapter.start + chapter.blocks; i++) {
          const text = root.get(i).get(0);
          text.insert(text.length, ` [edit ${peerIndex}]`);
        }
        root.insert(chapter.start + chapter.blocks, [xmlBlock("paragraph", `Append ${peerIndex} to ${chapter.name}`)]);
      }
      const update = updateFrom(peer, initial);
      peer.destroy();
      return update;
    });
    const [low, high] = peers;
    for (const edits of [[low], [high], [low, high], [high, low]]) {
      counts.scenarios++;
      const forwards = merge(base, move, ...edits);
      const backwards = merge(base, ...edits, move);
      if (JSON.stringify(forwards) !== JSON.stringify(backwards)) counts.divergentDeliveries++;
      const target = chapters[to].name;
      const moved = chapters[from].name;
      const byOwner = new Map();
      let owner = null;
      for (const line of forwards) {
        const title = line.split(" [edit")[0];
        if (names.includes(title)) owner = title;
        if (!byOwner.has(owner)) byOwner.set(owner, []);
        byOwner.get(owner).push(line);
      }
      const authors = edits.map(update => peers.indexOf(update));
      const order = chapters.map(chapter => chapter.name);
      order.splice(to, 0, ...order.splice(from, 1));
      assert.deepEqual([...byOwner.keys()], order);
      for (const { name, blocks } of chapters) {
        const lines = byOwner.get(name);
        const body = lines.slice(0, blocks);
        assert.deepEqual(body.map(line => line.split(" [edit")[0]), [
          name, ...Array.from({ length: blocks - 1 }, (_, i) => `${name} body ${i + 1}`),
        ]);
        for (const line of body) {
          assert.deepEqual([...line.matchAll(/\[edit (\d+)\]/g)].map(match => Number(match[1])).sort(), [...authors].sort());
        }
        assert.deepEqual(lines.slice(blocks).sort(), authors.map(i => `Append ${i} to ${name}`).sort());
      }
      const targetLines = byOwner.get(target) ?? [];
      if (authors.some(i => !targetLines.includes(`Append ${i} to ${target}`))) {
        counts.targetAppendUnderWrongHeading++;
      }
      const movedBlocks = (byOwner.get(moved) ?? []).filter(line => !line.startsWith("Append "));
      if (movedBlocks.length !== chapters[from].blocks || !movedBlocks.every(line =>
        authors.every(i => line.includes(`[edit ${i}]`)))) {
        counts.movedChapterWithMissingTextEdits++;
      }
    }
    mover.destroy();
    initial.destroy();
  }
  t.diagnostic(JSON.stringify(counts));
  assert.equal(counts.divergentDeliveries, 0);

  assert.equal(counts.targetAppendUnderWrongHeading, 0);
  assert.equal(counts.movedChapterWithMissingTextEdits, 0);
});
