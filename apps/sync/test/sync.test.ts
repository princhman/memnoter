import { SELF, env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deriveKey, encryptBlob, newSalt } from "../../shared-ui/src/lib/sync/crypto";
import { createSyncEngine, type SyncEngine } from "../../shared-ui/src/lib/sync/engine";
import { OWNERSHIP_FENCE_HEADER, OWNERSHIP_MOVES_PROTOCOL, PROTOCOL_HEADER, PROTOCOL_VERSION, toBase64, type ServerMessage, type VaultCapabilities } from "../../shared-ui/src/lib/sync/protocol";
import { BASE, MemoryDevice, blobStore, connector, signIn, waitFor } from "./helpers";
import contract from "./fixtures/protocol.json";

const salt = newSalt();
// Few iterations: the tests check behaviour, not key strength.
const keyPromise = deriveKey("correct horse battery staple", salt, 1000);

async function device(token: string, key?: CryptoKey) {
  const store = new MemoryDevice();
  const signedOut = { value: false };
  const engine = createSyncEngine({
    store,
    key: key ?? (await keyPromise),
    connect: connector(token),
    blobs: blobStore(token),
    onSignedOut: () => {
      signedOut.value = true;
    },
    merge: (updates) => Y.mergeUpdates(updates),
    pushDelayMs: 10,
  });
  return { store, engine, signedOut };
}

function synced(engine: SyncEngine) {
  return () => engine.status().state === "synced";
}

// A raw socket for protocol-level checks.
async function rawSocket(token: string) {
  const response = await SELF.fetch(`${BASE}/v1/sync`, {
    headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `memnoter.v1, auth.${token}` },
  });
  expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("memnoter.v1");
  const ws = response.webSocket!;
  ws.accept();
  const received: ServerMessage[] = [];
  ws.addEventListener("message", (event) => {
    if (event.data !== "pong") received.push(JSON.parse(event.data as string));
  });
  return { ws, received, send: (message: unknown) => ws.send(JSON.stringify(message)) };
}

describe("sync between devices", () => {
  it("merges concurrent edits on two devices", async () => {
    const { token } = await signIn("two@example.com");
    const a = await device(token);
    const b = await device(token);
    a.engine.start();
    b.engine.start();
    await waitFor(synced(a.engine));
    await waitFor(synced(b.engine));

    a.store.doc("note-1").getText("t").insert(0, "Hello");
    a.engine.nudge();
    await waitFor(() => b.store.text("note-1") === "Hello");

    // Both edit at once; Yjs merges without conflicts.
    a.store.doc("note-1").getText("t").insert(5, " world");
    b.store.doc("note-1").getText("t").insert(0, ">> ");
    a.engine.nudge();
    b.engine.nudge();
    await waitFor(() => a.store.text("note-1") === b.store.text("note-1") && a.store.text("note-1").length === 14);
    expect(a.store.text("note-1")).toBe(">> Hello world");
    await waitFor(() => a.store.outboxEntries.length === 0 && b.store.outboxEntries.length === 0);

    a.engine.stop();
    b.engine.stop();
  });

  it("catches up a device that was offline and merges what it did meanwhile", async () => {
    const { token } = await signIn("offline@example.com");
    const a = await device(token);
    a.engine.start();
    await waitFor(synced(a.engine));
    for (let i = 0; i < 50; i++) {
      a.store.doc(`note-${i % 5}`).getText("t").insert(0, `${i};`);
      a.engine.nudge();
    }
    await waitFor(() => a.store.outboxEntries.length === 0);

    // Edited offline before ever connecting.
    const c = await device(token);
    c.store.doc("note-0").getText("t").insert(0, "offline;");
    c.engine.start();
    await waitFor(() => c.store.outboxEntries.length === 0 && synced(c.engine)());
    for (let i = 0; i < 5; i++) {
      await waitFor(() => c.store.text(`note-${i}`).length > 0);
    }
    await waitFor(() => a.store.text("note-0").includes("offline;"));
    expect(c.store.text("note-0")).toBe(a.store.text("note-0"));
    expect(await c.store.cursor()).toBeGreaterThan(0);

    a.engine.stop();
    c.engine.stop();
  });

  it("stops with a clear error when the passphrase is wrong", async () => {
    const { token } = await signIn("wrongkey@example.com");
    const a = await device(token);
    a.engine.start();
    await waitFor(synced(a.engine));
    a.store.doc("note").getText("t").insert(0, "secret");
    a.engine.nudge();
    await waitFor(() => a.store.outboxEntries.length === 0);

    const wrong = await deriveKey("wrong passphrase", salt, 1000);
    const b = await device(token, wrong);
    b.engine.start();
    await waitFor(() => b.engine.status().state === "error");
    expect(b.engine.status().error).toMatch(/passphrase/);
    expect(b.store.text("note")).toBe("");
    a.engine.stop();
  });

  it("never moves the cursor past a batch that failed to apply", async () => {
    const { token } = await signIn("failed-batch@example.com");
    const a = await device(token);
    a.engine.start();
    await waitFor(synced(a.engine));
    a.store.doc("note").getText("t").insert(0, "must arrive");
    a.engine.nudge();
    await waitFor(() => a.store.outboxEntries.length === 0);

    // The first attempt to store remote changes fails, as a database error
    // or a failed blob download would. The server has already queued "ready"
    // right behind that batch.
    const b = await device(token);
    const applyRemote = b.store.applyRemote.bind(b.store);
    let failures = 0;
    b.store.applyRemote = async (entries, cursor) => {
      expect(await b.store.cursor()).toBe(0);
      if (failures++ === 0) {
        // Slow, like a database or blob download, so the server's "ready" is
        // already queued behind this batch when it fails.
        await new Promise((resolve) => setTimeout(resolve, 100));
        throw new Error("disk full");
      }
      return applyRemote(entries, cursor);
    };
    b.engine.start();
    await waitFor(() => failures >= 1);

    // After reconnecting it asks again from the stored cursor and catches up.
    await waitFor(() => b.store.text("note") === "must arrive", 15_000);
    expect(failures).toBeGreaterThanOrEqual(2);
    a.engine.stop();
    b.engine.stop();
  });

  it("deleting cloud data empties the server and signs out every device", async () => {
    const { token } = await signIn("wipe@example.com");
    const a = await device(token);
    a.engine.start();
    await waitFor(synced(a.engine));
    a.store.doc("note").getText("t").insert(0, "gone");
    a.engine.nudge();
    await waitFor(() => a.store.outboxEntries.length === 0);
    await put("files", "11111111-2222-3333-4444-555555555555", token, new Uint8Array([1, 2, 3]));

    const deleted = "aaaaaaaa-2222-3333-4444-555555555555";
    await SELF.fetch(`${BASE}/v1/files/${deleted}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}`, "X-Memnoter-Protocol-Version": String(PROTOCOL_VERSION) } });
    expect((await env.FILES.list()).objects.some((object) => object.key.endsWith(`/gone/${deleted}`))).toBe(true);
    const wipe = await SELF.fetch(`${BASE}/v1/vault`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
    expect(wipe.status).toBe(200);
    await waitFor(() => a.signedOut.value);
    expect(a.engine.status().state).toBe("error");

    // The old token no longer works, anywhere.
    expect((await SELF.fetch(`${BASE}/v1/key`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    const socket = await SELF.fetch(`${BASE}/v1/sync`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `memnoter.v1, auth.${token}` },
    });
    expect(socket.status).toBe(401);
    const objects = await env.FILES.list();
    expect(objects.objects.filter((object) => object.key.includes("11111111") || object.key.endsWith(`/gone/${deleted}`))).toEqual([]);
  });

  it("syncs a change too large for a log row through R2", async () => {
    const { token } = await signIn("large@example.com");
    const a = await device(token);
    const b = await device(token);
    a.engine.start();
    b.engine.start();
    await waitFor(synced(a.engine));
    await waitFor(synced(b.engine));
    // Random text does not compress: about 2.4 MB of Yjs update.
    const big = Array.from({ length: 1_200_000 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
    a.store.doc("huge").getText("t").insert(0, big + big);
    a.engine.nudge();
    await waitFor(() => b.store.text("huge").length === big.length * 2, 20_000);
    expect(a.engine.status().state).toBe("synced");
    a.engine.stop();
    b.engine.stop();
  });

  it("forgets a deleted document on the server", async () => {
    const { token } = await signIn("drop@example.com");
    const a = await device(token);
    a.engine.start();
    await waitFor(synced(a.engine));
    a.store.doc("kept").getText("t").insert(0, "k");
    a.store.doc("deleted").getText("t").insert(0, "d");
    a.engine.nudge();
    await waitFor(() => a.store.outboxEntries.length === 0);
    a.store.drop("deleted");
    a.engine.nudge();
    await waitFor(() => a.store.outboxEntries.length === 0);

    const c = await device(token);
    c.engine.start();
    await waitFor(() => synced(c.engine)() && c.store.text("kept") === "k");
    expect(c.store.docs.has("deleted")).toBe(false);
    a.engine.stop();
    c.engine.stop();
  });
});

function put(kind: string, id: string, token: string, bytes: Uint8Array) {
  return SELF.fetch(`${BASE}/v1/${kind}/${id}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Length": String(bytes.length) },
    body: bytes,
  });
}

describe("PDF ownership fence", () => {
  const file = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const activate = (token: string) => SELF.fetch(BASE + contract.paths.capabilities, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, [PROTOCOL_HEADER]: String(OWNERSHIP_MOVES_PROTOCOL) },
    body: JSON.stringify({ capability: contract.capabilities.pdfOwnershipMoves }),
  });
  const closed = (socket: Awaited<ReturnType<typeof rawSocket>>) => new Promise<number>(resolve => {
    socket.ws.addEventListener("close", event => { socket.ws.close(); resolve(event.code); }, { once: true });
  });
  const remove = (token: string, version: number, fence?: string) => SELF.fetch(BASE + contract.paths.files + file, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      [PROTOCOL_HEADER]: String(version),
      ...(fence ? { [OWNERSHIP_FENCE_HEADER]: fence } : {}),
    },
  });

  it("withholds the receipt while a previously admitted R2 upload is still writing", async () => {
    const { token, userId } = await signIn("files-fence-drain@example.com");
    const vault = env.VAULT.getByName(userId);
    // Real R2 receives part of a legacy upload, then waits for the rest.
    const stream = new FixedLengthStream(4);
    const writer = stream.writable.getWriter();
    const writing = SELF.fetch(BASE + contract.paths.files + file, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Length": "4" },
      body: stream.readable,
    });
    await writer.write(new Uint8Array([1, 2]));
    try {
      await waitFor(async () => runInDurableObject(vault, async (_instance, state) =>
        state.storage.sql.exec("select 1 from legacy_object_writes").toArray().length === 1));
      const activation = activate(token);
      const state = async () => (await SELF.fetch(BASE + contract.paths.capabilities, {
        headers: { Authorization: `Bearer ${token}` },
      })).json<VaultCapabilities>();
      await waitFor(async () => (await state()).pending);
      expect((await state()).fence).toBeNull();
      expect((await remove(token, PROTOCOL_VERSION)).status).toBe(503);

      await writer.write(new Uint8Array([3, 4]));
      await writer.close();
      expect((await writing).status).toBe(200);
      expect((await (await activation).json<VaultCapabilities>()).fence?.id).toBeTruthy();
    } finally {
      await writer.abort().catch(() => {});
    }
  });

  it("keeps protocol 2 syncing when an interrupted R2 upload blocks activation", async () => {
    const { token, userId } = await signIn("files-fence-interrupted@example.com");
    const stream = new FixedLengthStream(4);
    const writer = stream.writable.getWriter();
    const writing = SELF.fetch(BASE + contract.paths.files + file, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Length": "4" },
      body: stream.readable,
    });
    await writer.write(new Uint8Array([1, 2]));
    const vault = env.VAULT.getByName(userId);
    await waitFor(async () => runInDurableObject(vault, async (_instance, state) =>
      state.storage.sql.exec("select 1 from legacy_object_writes").toArray().length === 1));
    const activation = activate(token);
    await waitFor(async () => (await (await SELF.fetch(BASE + contract.paths.capabilities, {
      headers: { Authorization: `Bearer ${token}` },
    })).json<VaultCapabilities>()).pending);
    const during = await rawSocket(token);
    const duringClosed = closed(during);
    during.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => during.received.length > 0);
    expect(during.received[0]).toMatchObject({ t: "error", fatal: false });
    expect(await duringClosed).toBe(1013);
    expect((await remove(token, PROTOCOL_VERSION)).status).toBe(503);
    await writer.abort(new Error("Interrupted upload"));
    expect((await writing).status).toBe(500);
    expect((await activation).status).toBe(409);

    const legacy = await rawSocket(token);
    try {
      legacy.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
      await waitFor(() => legacy.received.length > 0);
      expect(legacy.received[0]).toEqual({ t: "ready", head: 0 });

      expect((await put("files", file, token, new Uint8Array([1, 2, 3, 4]))).status).toBe(200);
      expect((await activate(token)).status).toBe(409);
      legacy.send({ t: "push", id: 1, entries: [{ doc: "vault", data: "AA==" }] });
      await waitFor(() => legacy.received.length > 1);
      expect(legacy.received[1]).toEqual({ t: "ack", id: 1, seq: 1 });
    } finally {
      legacy.ws.close();
    }
  });

  it("blocks legacy replay, a persisted ready socket, and file deletes without this vault's receipt", async () => {
    const { token, userId } = await signIn("files-fence@example.com");
    const other = await signIn("files-unfenced@example.com");
    const before = await rawSocket(token);
    before.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => before.received.some(m => m.t === "ready"));
    before.send({ t: "push", id: 1, entries: [{ doc: "vault", data: "AA==" }] });
    await waitFor(() => before.received.some(m => m.t === "ack"));
    expect((await put("files", file, token, new Uint8Array([1, 2, 3]))).status).toBe(200);
    expect((await put("files", file, other.token, new Uint8Array([1, 2, 3]))).status).toBe(200);

    const beforeClosed = closed(before);
    const response = await activate(token);
    expect(response.status).toBe(200);
    const { fence } = await response.json<VaultCapabilities>();
    expect(fence?.head).toBe(1);
    expect(await beforeClosed).toBe(contract.closePolicy);
    expect((await remove(token, PROTOCOL_VERSION)).status).toBe(426);
    expect((await remove(token, OWNERSHIP_MOVES_PROTOCOL)).status).toBe(426);
    expect((await remove(token, OWNERSHIP_MOVES_PROTOCOL, crypto.randomUUID())).status).toBe(426);
    expect((await SELF.fetch(BASE + contract.paths.files + file, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
    expect((await remove(other.token, PROTOCOL_VERSION)).status).toBe(200);

    const legacy = await rawSocket(token);
    const legacyClosed = closed(legacy);
    legacy.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    expect(await legacyClosed).toBe(contract.closePolicy);
    expect(legacy.received.some(m => m.t === "entries" || m.t === "ready")).toBe(false);

    const hibernating = await rawSocket(token);
    const hibernatingClosed = closed(hibernating);
    await runInDurableObject(env.VAULT.getByName(userId), async (_instance, state) => {
      const socket = state.getWebSockets().find(ws => ws.readyState === WebSocket.OPEN)!;
      socket.serializeAttachment({ ready: true, version: PROTOCOL_VERSION });
    });
    // A stored ready flag alone could drop the whole vault or publish an old delete.
    hibernating.send({ t: "drop", doc: "vault" });
    expect(await hibernatingClosed).toBe(contract.closePolicy);

    const upgraded = await rawSocket(token);
    upgraded.send({ t: "hello", cursor: 0, v: OWNERSHIP_MOVES_PROTOCOL, fence: fence!.id });
    await waitFor(() => upgraded.received.some(m => m.t === "ready"));
    expect(upgraded.received[0]).toEqual({ t: "entries", entries: [{ seq: 1, doc: "vault", data: "AA==" }] });
    upgraded.send({ t: "push", id: 2, entries: [{ doc: "vault", data: "AQ==" }] });
    await waitFor(() => upgraded.received.some(m => m.t === "ack" && m.id === 2));
    expect((await remove(token, OWNERSHIP_MOVES_PROTOCOL, fence!.id)).status).toBe(200);
    expect((await SELF.fetch(BASE + contract.paths.files + file, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(410);
    upgraded.ws.close();
  });
});

describe("account deletion", () => {
  it("erases the vault and account, and leaves a replacement account safe from retries", async () => {
    const email = "delete-account@example.com";
    const { token, userId } = await signIn(email);
    const other = await signIn("keep-account@example.com");
    const auth = { Authorization: `Bearer ${token}` };
    const request = (path: string, method = "GET", headers: HeadersInit = auth, body?: string) =>
      SELF.fetch(BASE + path, { method, headers, body });
    const remove = () => request("/v1/account", "DELETE");
    const file = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const gone = "aaaaaaaa-bbbb-4ccc-8ddd-ffffffffffff";
    const bytes = new Uint8Array([1, 2, 3]);
    const key = JSON.stringify({ salt: "salt", check: "check" });

    expect((await request("/v1/account", "DELETE", { Authorization: "" })).status).toBe(401);
    expect((await request("/v1/key", "PUT", auth, key)).status).toBe(200);
    expect((await put("files", file, token, bytes)).status).toBe(200);
    expect((await put("blobs", "0123456789abcdef".repeat(2), token, bytes)).status).toBe(200);
    expect((await request(`/v1/files/${gone}`, "DELETE", {
      ...auth, "X-Memnoter-Protocol-Version": String(PROTOCOL_VERSION),
    })).status).toBe(200);
    expect((await put("files", file, other.token, bytes)).status).toBe(200);
    const pending = await request("/v1/auth/start", "POST", auth, JSON.stringify({ email }));
    const { devCode } = await pending.json<{ devCode: string }>();
    expect(devCode).toMatch(/^\d{6}$/);

    const socket = await rawSocket(token);
    socket.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => socket.received.some((message) => message.t === "ready"));
    socket.send({ t: "push", id: 1, entries: [{ doc: "snapshot", data: "AA==" }, { doc: "log", data: "AQ==" }] });
    await waitFor(() => socket.received.some((message) => message.t === "ack"));
    socket.send({ t: "compact", doc: "snapshot", upTo: 1, data: "AA==" });
    const closed = new Promise<number>((resolve) => socket.ws.addEventListener("close", (event) => {
      socket.ws.close();
      resolve(event.code);
    }));
    const vault = env.VAULT.getByName(userId);
    await runInDurableObject(vault, async (_instance, state) => {
      expect(state.storage.sql.exec("select doc from log").toArray()).toEqual([{ doc: "log" }]);
      expect(state.storage.sql.exec("select doc from snapshots").toArray()).toEqual([{ doc: "snapshot" }]);
    });

    expect((await remove()).status).toBe(200);
    expect(await closed).toBe(contract.closeSignedOut);
    await runInDurableObject(vault, async (instance, state) => {
      expect(state.storage.sql.exec("select doc from log").toArray()).toEqual([]);
      expect(state.storage.sql.exec("select doc from snapshots").toArray()).toEqual([]);
      expect(await instance.getKeyInfo()).toBeNull();
    });
    expect((await env.FILES.list({ prefix: `${userId}/` })).objects).toEqual([]);
    expect((await request(`/v1/files/${file}`, "GET", { Authorization: `Bearer ${other.token}` })).status).toBe(200);
    expect((await request("/v1/key", "PUT", auth, key)).status).toBe(401);
    expect((await put("files", file, token, bytes)).status).toBe(401);
    expect((await request("/v1/sync", "GET", {
      ...auth, Upgrade: "websocket", "Sec-WebSocket-Protocol": `memnoter.v1, auth.${token}`,
    })).status).toBe(401);
    expect((await request("/v1/auth/verify", "POST", auth, JSON.stringify({ email, code: devCode }))).status).toBe(401);

    const fresh = await signIn(email);
    expect(fresh.userId).not.toBe(userId);
    const freshAuth = { Authorization: `Bearer ${fresh.token}` };
    expect(await (await request("/v1/key", "GET", freshAuth)).json()).toEqual({ key: null });
    expect((await request("/v1/key", "PUT", freshAuth, key)).status).toBe(200);
    expect((await remove()).status).toBe(200);
    expect((await signIn(email)).userId).toBe(fresh.userId);
    expect(await (await request("/v1/key", "GET", freshAuth)).json()).toEqual({ key: JSON.parse(key) });
  });

  it("resumes after vault cleanup and rejects tokens revoked by an earlier wipe", async () => {
    const email = "retry-deletion@example.com";
    const original = await signIn(email);
    const remove = (path: string, token: string) => SELF.fetch(BASE + path, {
      method: "DELETE", headers: { Authorization: `Bearer ${token}` },
    });

    expect((await remove("/v1/vault", original.token)).status).toBe(200);
    const current = await signIn(email);
    expect(current.userId).toBe(original.userId);
    expect((await remove("/v1/account", original.token)).status).toBe(401);

    // Simulate losing the request after the vault phase, before the account record is cleared.
    expect(await env.VAULT.getByName(current.userId).deleteAccount(current.userId, Date.now())).toBe(true);
    expect((await signIn(email)).userId).toBe(current.userId);
    expect((await remove("/v1/account", current.token)).status).toBe(200);
    expect((await signIn(email)).userId).not.toBe(current.userId);
  });
});

describe("images", () => {
  it("deletes only the authenticated user's image and is idempotent", async () => {
    const alice = await signIn("delete-a@example.com");
    const bob = await signIn("delete-b@example.com");
    const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    await put("files", id, alice.token, new Uint8Array([1]));
    const remove = (fileId: string, token?: string) => SELF.fetch(`${BASE}/v1/files/${fileId}`, {
      method: "DELETE",
      headers: token ? { Authorization: `Bearer ${token}`, "X-Memnoter-Protocol-Version": String(PROTOCOL_VERSION) } : {},
    });
    expect((await remove(id)).status).toBe(401);
    expect((await remove("invalid", alice.token)).status).toBe(400);
    expect((await remove(id, bob.token)).status).toBe(200);
    const get = () => SELF.fetch(`${BASE}/v1/files/${id}`, { headers: { Authorization: `Bearer ${alice.token}` } });
    expect((await get()).status).toBe(200);
    expect((await remove(id, alice.token)).status).toBe(200);
    expect((await get()).status).toBe(410);
    expect((await put("files", id, alice.token, new Uint8Array([2]))).status).toBe(410);
    expect((await get()).status).toBe(410);
    expect((await remove(id, alice.token)).status).toBe(200);
  });

  it("stores and serves encrypted images per user", async () => {
    const alice = await signIn("files-a@example.com");
    const bob = await signIn("files-b@example.com");
    const id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    expect((await put("files", id, alice.token, new Uint8Array([9, 8, 7]))).status).toBe(200);

    const get = (token: string) =>
      SELF.fetch(`${BASE}/v1/files/${id}`, { headers: { Authorization: `Bearer ${token}` } });
    const mine = await get(alice.token);
    expect(new Uint8Array(await mine.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7]));
    // Another account cannot see it.
    expect((await get(bob.token)).status).toBe(404);

    expect((await put("files", "../escape", alice.token, new Uint8Array([1]))).status).toBe(404);
    expect((await put("files", "not-a-uuid", alice.token, new Uint8Array([1]))).status).toBe(400);
    expect((await SELF.fetch(`${BASE}/v1/files/${id}`)).status).toBe(401);
  });
});

describe("vault protocol", () => {
  it("resumes at every frame boundary when snapshots share a sequence with a log entry", async () => {
    const { token } = await signIn("snapshot-reconnect@example.com");
    const writer = await rawSocket(token);
    writer.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => writer.received.some(m => m.t === "ready"));
    const docs = ["first", "a", "b", "c", "log"];
    writer.send({ t: "push", id: 1, entries: docs.map(doc => ({ doc, data: "AA==" })) });
    await waitFor(() => writer.received.some(m => m.t === "ack"));
    const ack = writer.received.find(m => m.t === "ack")!;
    // Two snapshots individually exceed the frame target. A smaller one
    // exercises a shared sequence with multiple rows in the same frame.
    const large = toBase64(new Uint8Array(410_000));
    for (const doc of ["a", "b", "c"]) {
      writer.send({ t: "compact", doc, upTo: ack.seq, data: doc === "a" ? "AQ==" : large });
    }
    writer.send({ t: "hello", cursor: ack.seq, v: PROTOCOL_VERSION });
    await waitFor(() => writer.received.filter(m => m.t === "ready").length === 2);
    writer.ws.close();

    async function replay(cursor: number) {
      const reader = await rawSocket(token);
      reader.send({ t: "hello", cursor, v: PROTOCOL_VERSION });
      await waitFor(() => reader.received.some(m => m.t === "ready"));
      reader.ws.close();
      return reader.received.filter(m => m.t === "entries").map(m => m.entries);
    }
    const frames = await replay(0);
    expect(frames.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i <= frames.length; i++) {
      const prefix = frames.slice(0, i).flat();
      const cursor = Math.max(...prefix.map(e => e.seq));
      const remaining = await replay(cursor);
      const seen = new Set([...prefix, ...remaining.flat()].map(e => e.doc));
      expect(seen).toEqual(new Set(docs));
      if (i === frames.length) expect(remaining).toEqual([]);
    }
  });

  it("serves snapshots in place of compacted entries", async () => {
    const { token } = await signIn("compact@example.com");
    const key = await keyPromise;
    const shard = "r-card-state-4d";
    const reviews = "r-source";
    const blob = async (doc: string, text: string) => {
      const yDoc = new Y.Doc();
      yDoc.getText("t").insert(0, text);
      return toBase64(await encryptBlob(key, doc, Y.encodeStateAsUpdate(yDoc)));
    };

    const one = await rawSocket(token);
    one.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => one.received.some((m) => m.t === "ready"));
    one.send({
      t: "push",
      id: 1,
      entries: [
        { doc: shard, data: await blob(shard, "a") },
        { doc: reviews, data: await blob(reviews, "b") },
        { doc: shard, data: await blob(shard, "c") },
      ],
    });
    await waitFor(() => one.received.some((m) => m.t === "ack"));
    const ack = one.received.find((m) => m.t === "ack") as { seq: number };
    const snapshot = await blob(shard, "ac");
    one.send({ t: "compact", doc: shard, upTo: ack.seq, data: snapshot });
    // A stale snapshot does not replace a newer one.
    one.send({ t: "compact", doc: shard, upTo: ack.seq - 1, data: await blob(shard, "stale") });

    const two = await rawSocket(token);
    two.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => two.received.some((m) => m.t === "ready"));
    const entries = two.received.flatMap((m) => (m.t === "entries" ? m.entries : []));
    expect(entries.map((entry) => entry.doc)).toEqual([reviews, shard]);
    expect(entries[1]).toEqual({ seq: ack.seq, doc: shard, data: snapshot });
    expect(two.received.at(-1)).toEqual({ t: "ready", head: ack.seq });

    // From a cursor past the compaction nothing is resent.
    const three = await rawSocket(token);
    three.send({ t: "hello", cursor: ack.seq, v: PROTOCOL_VERSION });
    await waitFor(() => three.received.some((m) => m.t === "ready"));
    expect(three.received).toEqual([{ t: "ready", head: ack.seq }]);

    // Dropping a note’s reviews leaves its compacted card metadata shard.
    one.send({ t: "drop", doc: reviews });
    const four = await rawSocket(token);
    four.send({ t: "hello", cursor: 0, v: PROTOCOL_VERSION });
    await waitFor(() => four.received.some((m) => m.t === "ready"));
    expect(four.received.flatMap((m) => (m.t === "entries" ? m.entries : [])).map((e) => e.doc)).toEqual([shard]);
    for (const socket of [one, two, three, four]) socket.ws.close();
  });

  it("rejects pushes before hello and old protocol versions", async () => {
    const { token } = await signIn("strict@example.com");
    const early = await rawSocket(token);
    early.send({ t: "push", id: 1, entries: [{ doc: "x", data: "AAAA" }] });
    await waitFor(() => early.received.length > 0);
    expect(early.received[0]).toMatchObject({ t: "error" });

    const old = await rawSocket(token);
    old.send({ t: "hello", cursor: 0, v: 0 });
    await waitFor(() => old.received.length > 0);
    expect(old.received[0]).toMatchObject({ t: "error", fatal: true });
  });

  it("answers protocol pings with pong", async () => {
    const { token } = await signIn("ping@example.com");
    const response = await SELF.fetch(`${BASE}/v1/sync`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": `memnoter.v1, auth.${token}` },
    });
    const ws = response.webSocket!;
    ws.accept();
    const messages: string[] = [];
    ws.addEventListener("message", (event) => messages.push(event.data as string));
    ws.send("ping");
    await waitFor(() => messages.includes("pong"));
    ws.close();
  });
});
