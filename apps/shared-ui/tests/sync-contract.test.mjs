import { test } from "node:test";
import assert from "node:assert/strict";
import contract from "../../sync/test/fixtures/protocol.json" with { type: "json" };
import { makeBlobRef, readBlobRef, fromBase64 } from "../src/lib/sync/protocol.ts";
import { deriveKey, exportKey, verifyKeyCheck, decryptBlob } from "../src/lib/sync/crypto.ts";
test("WebCrypto reads the native protocol known-answer vector and authenticates AAD", async () => {
  const v = contract.keyCheck.vector;
  const key = await deriveKey(v.passphrase, v.salt);
  assert.equal(await exportKey(key), v.key);
  assert.equal(await verifyKeyCheck(key, v.check), true);
  await assert.rejects(decryptBlob(key, "other", fromBase64(v.check)));
  assert.equal(readBlobRef(makeBlobRef(contract.blobRef.id)), contract.blobRef.id);
});

test("oversized and skipped snapshots leave the log intact and sync running", async t => {
  const { createSyncEngine } = await import("../src/lib/sync/engine.ts");
  const sent = [];
  const socket = { send: data => sent.push(JSON.parse(data)), close() {} };
  const engine = createSyncEngine({
    key: await deriveKey("example", contract.keyCheck.vector.salt, 1),
    connect: () => socket,
    store: {
      cursor: async () => 7,
      outbox: async () => [],
      snapshot: async doc => {
        if (doc === "oversized") return new Uint8Array(contract.MAX_LARGE_BLOB_BYTES - 28);
        if (doc === "skipped") return new Uint8Array();
        return new Uint8Array([1]);
      },
    },
  });
  t.after(() => engine.stop());
  engine.start();
  socket.onopen();
  socket.onmessage(JSON.stringify({ t: "ready", head: 7 }));
  for (const doc of ["oversized", "skipped", "other"]) {
    socket.onmessage(JSON.stringify({ t: "compact-hint", doc, upTo: 7 }));
  }
  await engine.idle();
  assert.equal(engine.status().state, "synced");
  assert.deepEqual(sent.map(m => [m.t, m.doc]), [["hello", undefined], ["compact", "other"]]);
});
