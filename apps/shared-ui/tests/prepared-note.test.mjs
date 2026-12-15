import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mockIPC, clearMocks } from "@tauri-apps/api/mocks";
import * as Y from "yjs";
import { applySavedContent, contentKey, openNoteDocument, prepareNoteContent } from "../src/lib/content.ts";
import { isNoteFromNewerVersion } from "../src/lib/editor-schema.ts";
import { queryClient } from "../src/lib/query-client.ts";

globalThis.window = {};
afterEach(() => {
  clearMocks();
  queryClient.clear();
});

function snapshot(kind = "paragraph") {
  const source = new Y.Doc();
  const node = new Y.XmlElement(kind);
  const text = new Y.XmlText();
  text.insert(0, "Question :: Answer");
  node.insert(0, [text]);
  source.getXmlFragment("default").insert(0, [node]);
  const state = Array.from(Y.encodeStateAsUpdate(source));
  source.destroy();
  return { state, updates: [], files: [{ id: "keep", file_type: "image/png" }] };
}

test("pressing a note decodes it once without cleanup and collects opening repairs only", async () => {
  const calls = [];
  mockIPC((name, args) => {
    calls.push(name === "core" ? args.command : name);
    return snapshot();
  });
  await prepareNoteContent("card");
  assert.deepEqual(calls, ["get_content"]);
  const { doc, changes } = openNoteDocument("card", false);
  const paragraph = doc.getXmlFragment("default").get(0);
  assert.equal(paragraph.get(0).toString(), "Question :: Answer");
  paragraph.setAttribute("cardId", "repaired");
  applySavedContent(doc, queryClient.getQueryData(contentKey("card")));
  assert.equal(changes.length, 1);
  const reopened = openNoteDocument("card", false);
  assert.equal(reopened.doc.getXmlFragment("default").length, 0);
  applySavedContent(reopened.doc, queryClient.getQueryData(contentKey("card")));
  assert.equal(reopened.changes.length, 0);
  Y.applyUpdate(reopened.doc, new Uint8Array(changes[0]));
  assert.equal(reopened.doc.getXmlFragment("default").get(0).getAttribute("cardId"), "repaired");
  doc.destroy();
  reopened.doc.destroy();
});

test("pending saves, invalidation or new query publication discard the prepared copy", async () => {
  mockIPC(() => snapshot());
  for (const reason of ["pending", "invalidated", "replaced"]) {
    await prepareNoteContent(reason);
    const queryKey = contentKey(reason);
    if (reason === "invalidated") await queryClient.invalidateQueries({ queryKey });
    if (reason === "replaced") queryClient.setQueryData(queryKey, snapshot("futureBlock"));
    const { doc } = openNoteDocument(reason, reason === "pending");
    assert.equal(doc.getXmlFragment("default").length, 0);
    applySavedContent(doc, queryClient.getQueryData(queryKey));
    assert.equal(isNoteFromNewerVersion(doc), reason === "replaced");
    doc.destroy();
  }
});

test("a late prefetch cannot replace a newer press or hide unknown content", async () => {
  let resolve;
  const delayed = new Promise(done => { resolve = done; });
  mockIPC((name, args) => (name === "core" ? args.args : args).moduleId === "slow" ? delayed : snapshot("futureBlock"));
  const slow = prepareNoteContent("slow");
  await prepareNoteContent("fast");
  resolve(snapshot());
  await slow;
  const { doc, changes } = openNoteDocument("fast", false);
  assert.ok(isNoteFromNewerVersion(doc));
  assert.deepEqual(changes, []);
  doc.destroy();
});

test("a press reuses the hover decode and respects an intervening replacement", async () => {
  let reads = 0;
  mockIPC(() => { reads++; return snapshot(); });
  await prepareNoteContent("hover");
  // A second decode would discard the first snapshot and leave a synchronous
  // open without a prepared document until the next microtask.
  const pressed = prepareNoteContent("hover");
  const first = openNoteDocument("hover", false);
  assert.equal(first.doc.getXmlFragment("default").length, 1);
  await pressed;
  assert.equal(reads, 1);
  first.doc.destroy();

  await prepareNoteContent("hover");
  queryClient.setQueryData(contentKey("hover"), snapshot("futureBlock"));
  await prepareNoteContent("hover");
  const next = openNoteDocument("hover", false);
  assert.ok(isNoteFromNewerVersion(next.doc));
  next.doc.destroy();
});
