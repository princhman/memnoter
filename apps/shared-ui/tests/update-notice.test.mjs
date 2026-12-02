import { test } from "node:test";
import assert from "node:assert/strict";
import { createSyncEngine } from "../src/lib/sync/engine.ts";
import { deleteObject, putObject, getObject, SyncApiError } from "../src/lib/sync/account.ts";
import { updateRequiredStore } from "../src/lib/update-required.ts";
import { UPDATE_REQUIRED_MESSAGE, PROTOCOL_HEADER, PROTOCOL_VERSION } from "../src/lib/sync/protocol.ts";

test("fatal protocol refusal shows a sticky update notice, other fatal errors do not", async () => {
  for (const [message, expected] of [["Wrong passphrase", false], [UPDATE_REQUIRED_MESSAGE, true]]) {
    updateRequiredStore.setState(() => false);
    const socket = { send() {}, close() {}, onopen: null, onmessage: null, onclose: null };
    const engine = createSyncEngine({ store: { cursor: async () => 0 }, key: {}, connect: () => socket });
    engine.start();
    socket.onmessage(JSON.stringify({ t: "error", fatal: true, message }));
    await engine.idle();
    assert.equal(engine.status().state, "error");
    assert.equal(updateRequiredStore.state, expected);
    engine.stop();
    assert.equal(updateRequiredStore.state, expected);
  }
});

test("file and blob requests carry protocol and surface 426 as an update notice", async () => {
  const original = globalThis.fetch;
  try {
    for (const operation of [() => deleteObject("https://sync.test", "token", "id"), () => putObject("https://sync.test", "token", "blobs", "id", new Uint8Array([1])), () => getObject("https://sync.test", "token", "files", "id")]) {
      updateRequiredStore.setState(() => false);
      globalThis.fetch = async (_url, init) => {
        assert.equal(init.headers.Authorization, "Bearer token");
        assert.equal(init.headers[PROTOCOL_HEADER], String(PROTOCOL_VERSION));
        return Response.json({ error: UPDATE_REQUIRED_MESSAGE }, { status: 426 });
      };
      await assert.rejects(operation, error => error instanceof SyncApiError && error.status === 426);
      assert.equal(updateRequiredStore.state, true);
    }
  } finally { globalThis.fetch = original; }
});
