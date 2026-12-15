import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import * as Y from "yjs";
import { applySavedContent, cleanupOpenedNote, noteContentQuery, patchContent } from "../src/lib/content.ts";
import { queryClient } from "../src/lib/query-client.ts";

globalThis.window = {};
afterEach(() => {
  clearMocks();
  queryClient.clear();
});

async function loadContent(moduleId, document) {
  const options = noteContentQuery(moduleId);
  const content = await options.queryFn();
  queryClient.setQueryData(options.queryKey, content);
  const doc = document ?? new Y.Doc();
  try {
    applySavedContent(doc, content);
    await cleanupOpenedNote(moduleId, content, doc);
    return queryClient.getQueryData(options.queryKey);
  } finally {
    if (!document) doc.destroy();
  }
}

function image(id) {
  const node = new Y.XmlElement("image");
  node.setAttribute("fileId", id);
  return node;
}

function files(...ids) {
  return ids.map((id) => ({ id, path: `/files/${id}`, file_type: "image/png" }));
}

test("opening a long edit history publishes only the complete document and preserves undo", async () => {
  const source = new Y.Doc();
  const root = source.getXmlFragment("default");
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText();
  text.insert(0, "Saved text");
  paragraph.insert(0, [text]);
  root.insert(0, [paragraph, image("keep")]);
  const state = Array.from(Y.encodeStateAsUpdate(source));
  const updates = [];
  source.on("update", (bytes) => updates.push({ id: updates.length + 1, bytes: Array.from(bytes) }));
  for (let i = 0; i < 250; i++) text.insert(text.length, ".");
  const content = { state, updates, files: files("keep", "unused") };
  mockIPC((command, args) => {
    if (command === "core") { command = args.command; args = args.args; }
    if (command === "get_content") return content;
    assert.equal(command, "cleanup_files");
    assert.deepEqual(args.fileIds, ["unused"]);
    assert.equal(args.expectedUpdateId, 250);
    return ["unused"];
  });

  const document = new Y.Doc();
  const restoredRoot = document.getXmlFragment("default");
  const history = new Y.UndoManager(restoredRoot);
  const visibleStates = [];
  restoredRoot.observeDeep((_, transaction) => {
    visibleStates.push({ content: restoredRoot.toString(), origin: transaction.origin });
  });
  try {
    const loaded = await loadContent("batched-opening", document);
    assert.equal(restoredRoot.toString(), root.toString());
    assert.equal(visibleStates.length, 1, "opening must not expose intermediate edits");
    assert.deepEqual(visibleStates, [{ content: root.toString(), origin: "tauri-load" }]);
    assert.deepEqual(loaded.files.map((file) => file.id), ["keep"]);
    assert.deepEqual(loaded.updates, updates, "retain update IDs for later compaction");
    assert.equal(history.undoStack.length, 0, "loading is not an undoable edit");
    restoredRoot.get(0).get(0).insert(0, "New edit ");
    history.undo();
    assert.equal(restoredRoot.toString(), root.toString(), "undo only reverts the new edit");
  } finally {
    history.destroy();
    document.destroy();
    source.destroy();
  }
});

test("startup cleanup respects drawing sources, saved updates, duplicate references, and later loads", async () => {
  const doc = new Y.Doc();
  const root = doc.getXmlFragment("default");
  const quote = new Y.XmlElement("blockquote");
  quote.insert(0, [image("shared")]);
  root.insert(0, [image("removed"), image("shared"), quote]);
  const state = Array.from(Y.encodeStateAsUpdate(doc));
  const updates = [];
  doc.on("update", (bytes) => updates.push({ id: updates.length + 1, bytes: Array.from(bytes) }));
  doc.transact(() => {
    root.delete(0, 2);
    const drawing = image("new");
    drawing.setAttribute("drawing", { version: 1, sourceId: "drawing-source", previewId: "drawing-preview" });
    root.insert(0, [drawing]);
  });

  let content = { state, updates: [...updates], files: files("removed", "shared", "new", "drawing-source", "drawing-preview", "abandoned") };
  const cleanups = [];
  mockIPC((command, args) => {
    if (command === "core") { command = args.command; args = args.args; }
    if (command === "get_content") return content;
    assert.equal(command, "cleanup_files");
    cleanups.push(args);
    // The backend may keep an unused file when its disk removal fails.
    return ["removed"];
  });

  const loaded = await loadContent("lifecycle");
  assert.deepEqual(cleanups, [{
    moduleId: "lifecycle",
    fileIds: ["removed", "abandoned"],
    expectedState: state,
    expectedUpdateId: 1,
  }]);
  assert.deepEqual(loaded.files.map((file) => file.id), ["shared", "new", "drawing-source", "drawing-preview", "abandoned"]);

  root.delete(0, root.length);
  content = { ...loaded, updates: [...updates] };
  await loadContent("lifecycle");
  assert.equal(cleanups.length, 1, "refetch must not delete images recoverable through undo");
  doc.destroy();
});

test("incomplete Yjs update chains cannot authorize deletion", async () => {
  const doc = new Y.Doc();
  const root = doc.getXmlFragment("default");
  root.insert(0, [image("earlier")]);
  let later;
  doc.on("update", (bytes) => { later = Array.from(bytes); });
  root.insert(1, [image("later")]);
  mockIPC((command, args) => {
    if (command === "core") { command = args.command; args = args.args; }
    assert.equal(command, "get_content", "cleanup must be skipped");
    return { state: [], updates: [{ id: 2, bytes: later }], files: files("earlier", "later") };
  });
  const loaded = await loadContent("incomplete");
  assert.equal(loaded.files.length, 2);
  doc.destroy();
});

test("invalid content blocks opening and cleanup errors preserve the original file metadata", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const invalid of [true, false]) {
    const content = { state: invalid ? [255] : [], updates: [], files: files("unused") };
    mockIPC((command, args) => {
      if (command === "core") { command = args.command; args = args.args; }
      if (command === "get_content") return content;
      assert.equal(invalid, false, "invalid content must not authorize cleanup");
      throw new Error("storage unavailable");
    });
    if (invalid) await assert.rejects(loadContent("failure-true"));
    else assert.equal(await loadContent("failure-false"), content);
  }
});

test("reading ahead is read-only and cleanup keeps concurrent saves and files", async () => {
  const id = "read-ahead";
  const options = noteContentQuery(id);
  const cleanup = Promise.withResolvers();
  const commands = [];
  mockIPC((command, args) => {
    if (command === "core") command = args.command;
    commands.push(command);
    if (command === "get_content") return { state: [], updates: [], files: files("abandoned") };
    if (command === "cleanup_files") return cleanup.promise;
    throw new Error(command);
  });
  await queryClient.prefetchQuery(options);
  const content = await queryClient.fetchQuery(options);
  assert.deepEqual(commands, ["get_content"]);
  const doc = new Y.Doc();
  try {
    const pending = cleanupOpenedNote(id, content, doc);
    const update = { id: 1, bytes: [0, 0] };
    patchContent(id, old => ({ ...old, updates: [update], files: [...old.files, ...files("new")] }));
    cleanup.resolve(["abandoned"]);
    await pending;
    assert.deepEqual(commands, ["get_content", "cleanup_files"]);
    assert.deepEqual(queryClient.getQueryData(options.queryKey), { state: [], updates: [update], files: files("new") });
  } finally {
    doc.destroy();
  }
});

test("compact reads decode binary snapshots and preserve ordered updates and files", async () => {
  mockIPC((command, payload) => {
    assert.equal(command, "core");
    assert.equal(payload.command, "get_content");
    assert.equal(payload.args.base64, true);
    return {
      state: "AID/",
      updates: [{ id: 7, bytes: "AQI=" }, { id: 9, bytes: "/w==" }],
      files: files("example"),
    };
  });
  assert.deepEqual(await noteContentQuery("compact").queryFn(), {
    state: Uint8Array.of(0, 128, 255),
    updates: [{ id: 7, bytes: Uint8Array.of(1, 2) }, { id: 9, bytes: Uint8Array.of(255) }],
    files: files("example"),
  });
});

test("compact snapshots remain binary in the cache but cleanup sends a JSON byte array", async () => {
  const source = new Y.Doc();
  source.getXmlFragment("default").insert(0, [image("keep")]);
  const bytes = Y.encodeStateAsUpdate(source);
  source.destroy();
  let cleanup;
  mockIPC((command, payload) => {
    if (payload.command === "get_content") return {
      state: Buffer.from(bytes).toString("base64"), updates: [], files: files("keep", "unused"),
    };
    cleanup = payload.args;
    return [];
  });
  const cached = await loadContent("compact-cleanup");
  assert.deepEqual(cached.state, bytes);
  assert.deepEqual(cleanup.expectedState, Array.from(bytes));
  assert.deepEqual(cleanup.fileIds, ["unused"]);
});
