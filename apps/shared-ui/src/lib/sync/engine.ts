// Moves encrypted Yjs updates between this device's database and the sync
// server. It knows nothing about Tauri or React: storage, the socket and the
// timers are passed in, so tests can run it against the real Worker.
//
// Guarantees:
// - An outbox entry is deleted only after the server acknowledged storing it;
//   after a dropped connection it is sent again, which is harmless because
//   applying a Yjs update twice changes nothing.
// - Remote entries are applied and the cursor advanced in one local
//   transaction (SyncStore.applyRemote), in seq order, one batch at a time.

import { reportSyncRefusal } from "../update-required.ts";
import { decryptBlob, encryptBlob, ENCRYPTED_BLOB_OVERHEAD } from "./crypto";
import {
  CLOSE_OWNERSHIP_FENCE_CHANGED, CLOSE_SIGNED_OUT, CLOSE_POLICY, PUSH_BATCH_BYTES, SYNC_CONTRACT, MAX_LARGE_BLOB_BYTES,
  MAX_BLOB_BYTES,
  makeBlobRef,
  newBlobId,
  readBlobRef,
  PING,
  PONG,
  PROTOCOL_VERSION,
  OWNERSHIP_MOVES_PROTOCOL,
  fromBase64,
  toBase64,
  type ClientMessage,
  type PushEntry,
  type ServerMessage,
  type WireEntry,
} from "./protocol";

// An entry with empty bytes asks the server to forget the document.
export type OutboxEntry = { id: number; doc: string; bytes: Uint8Array };
export type RemoteEntry = { seq: number; doc: string; bytes: Uint8Array };

export interface SyncStore {
  cursor(): Promise<number>;
  // The oldest entries first, about `limitBytes` in total (at least one).
  outbox(limitBytes: number): Promise<OutboxEntry[]>;
  // Deletes outbox entries with id <= maxId.
  ackOutbox(maxId: number): Promise<void>;
  // Applies the entries and sets the cursor, atomically.
  applyRemote(entries: RemoteEntry[], cursor: number): Promise<void>;
  setCursor(cursor: number): Promise<void>;
  // The document's full local state, or null when it no longer exists.
  snapshot(doc: string): Promise<Uint8Array | null>;
}

// Stores blobs too large for the log (R2 behind the Worker).
export interface BlobStore {
  put(id: string, blob: Uint8Array): Promise<void>;
  get(id: string): Promise<Uint8Array>;
}

export interface SyncSocket {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((data: string) => void) | null;
  onclose: ((code: number, reason: string) => void) | null;
}

export type SyncState = "idle" | "connecting" | "syncing" | "synced" | "offline" | "error";

export type SyncStatus = {
  state: SyncState;
  error: string | null;
  lastSyncedAt: number | null;
};

export type SyncEngineOptions = {
  store: SyncStore;
  key: CryptoKey;
  connect: () => SyncSocket;
  // Without it, a change too large for the log stops sync with an error.
  blobs?: BlobStore;
  // Every device was signed out (the cloud data was deleted).
  onSignedOut?: () => void;
  // Combines several updates of one document; defaults to sending them apart.
  merge?: (updates: Uint8Array[]) => Uint8Array;
  onStatus?: (status: SyncStatus) => void;
  onReplayEntries?: () => void;
  // Called after remote entries were applied, with the documents they touched.
  onApplied?: (docs: Set<string>) => void;
  ownershipFence?: string;
  onReady?: () => Promise<void>;
  onFenceChanged?: () => void;
  pushDelayMs?: number;
  pingEveryMs?: number;
  now?: () => number;
};



// An error that retrying cannot fix, such as a wrong passphrase.
class FatalSyncError extends Error {}

const MANUAL_SYNC_TIMEOUT_MS = 30_000;


export function createSyncEngine({
  store,
  key,
  connect,
  blobs,
  onSignedOut,
  merge,
  onStatus,
  onReplayEntries,
  onApplied,
  ownershipFence,
  onReady,
  onFenceChanged,
  pushDelayMs = SYNC_CONTRACT.PUSH_DELAY_MS,
  pingEveryMs = SYNC_CONTRACT.PING_EVERY_MS,
  now = () => Date.now(),
}: SyncEngineOptions) {
  let socket: SyncSocket | null = null;
  let running = false;
  let ready = false;
  let inflight: { id: number; maxOutboxId: number } | null = null;
  let nextPushId = 1;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let manualSync: {
    timer: ReturnType<typeof setTimeout>;
    finishUploads?: () => Promise<string | null>;
    waitingForUploads: boolean;
  } | null = null;
  let awaitingPong = false;
  let attempts = 0;
  // Server messages are handled strictly one after another. Each task belongs
  // to the connection that queued it: when that connection fails or closes,
  // the generation moves on and its remaining tasks are skipped. Otherwise a
  // "ready" queued behind a failed batch would move the cursor past entries
  // that were never applied, and they would be skipped for good.
  let chain: Promise<void> = Promise.resolve();
  let generation = 0;
  let status: SyncStatus = { state: "idle", error: null, lastSyncedAt: null };

  function setStatus(next: Partial<SyncStatus>) {
    if (next.state && next.state !== "connecting" && next.state !== "syncing") {
      if (manualSync) clearTimeout(manualSync.timer);
      manualSync = null;
    }
    status = { ...status, ...next };
    onStatus?.(status);
  }

  async function hello() {
    const owner = generation;
    const cursor = await store.cursor();
    if (owner !== generation) return;
    send(ownershipFence
      ? { t: "hello", cursor, v: OWNERSHIP_MOVES_PROTOCOL, fence: ownershipFence, ownershipAware: true }
      : { t: "hello", cursor, v: PROTOCOL_VERSION, ...(onFenceChanged ? { ownershipAware: true } : {}) });
  }

  function open() {
    if (!running) return;
    setStatus({ state: "connecting" });
    ready = false;
    inflight = null;
    generation += 1;
    const current = connect();
    socket = current;
    current.onopen = () => {
      if (socket !== current) return;
      attempts = 0;
      setStatus({ state: "syncing", error: null });
      enqueue(hello);
      startPing(current);
    };
    current.onmessage = (data) => {
      if (socket !== current) return;
      if (data === PONG) {
        awaitingPong = false;
        return;
      }
      let message: ServerMessage;
      try {
        message = JSON.parse(data);
      } catch {
        return;
      }
      enqueue(() => handle(message));
    };
    current.onclose = (code, reason) => {
      if (socket !== current) return;
      socket = null;
      ready = false;
      inflight = null;
      generation += 1;
      stopPing();
      if (!running) return;
      if (code === CLOSE_SIGNED_OUT) {
        stopEngine();
        setStatus({ state: "error", error: "Signed out because the cloud data was deleted." });
        onSignedOut?.();
        return;
      }
      if (code === CLOSE_OWNERSHIP_FENCE_CHANGED && onFenceChanged) {
        onFenceChanged();
        return;
      }
      if (code === CLOSE_POLICY) {
        reportSyncRefusal(reason);
        setStatus({ state: "error", error: reason || "The sync server refused this device" });
        return;
      }
      setStatus({ state: "offline", error: reason || "Could not connect to sync." });
      scheduleReconnect();
    };
  }

  function enqueue(task: () => Promise<void>) {
    const owner = generation;
    chain = chain.then(() => (owner === generation ? task() : undefined)).catch((error) => {
      if (!running || owner !== generation) return;
      console.error("Sync failed:", error);
      // Whatever is still queued from this connection must not run.
      generation += 1;
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof FatalSyncError) {
        reportSyncRefusal(message);
        stopEngine();
        setStatus({ state: "error", error: message });
        return;
      }
      // Start over from the stored cursor; nothing was acknowledged wrongly.
      const current = socket;
      socket = null;
      current?.close(4000, "client error");
      setStatus({ state: "offline", error: message });
      scheduleReconnect();
    });
  }

  function send(message: ClientMessage) {
    socket?.send(JSON.stringify(message));
  }

  async function handle(message: ServerMessage) {
    switch (message.t) {
      case "entries":
        return applyEntries(message.entries);
      case "ready": {
        const owner = generation;
        const cursor = await store.cursor();
        if (owner !== generation) return;
        if (message.head > cursor) await store.setCursor(message.head);
        if (owner !== generation) return;
        await onReady?.();
        if (owner !== generation) return;
        ready = true;
        return push();
      }
      case "ack": {
        if (!inflight || inflight.id !== message.id) return;
        const owner = generation;
        await store.ackOutbox(inflight.maxOutboxId);
        if (owner !== generation) return;
        // Every entry before this one already reached this socket and was
        // applied: the server handles messages one at a time and broadcasts
        // each push before acknowledging the next.
        const cursor = await store.cursor();
        if (owner !== generation) return;
        if (message.seq > cursor) await store.setCursor(message.seq);
        if (owner !== generation) return;
        inflight = null;
        return push();
      }
      case "compact-hint":
        return compact(message.doc, message.upTo);
      case "error":
        if (message.fatal) throw new FatalSyncError(message.message);
        // A rejected push is never acknowledged; reconnect and try again.
        throw new Error(message.message);
    }
  }

  async function applyEntries(wire: WireEntry[]) {
    if (wire.length === 0) return;
    if (!ready) onReplayEntries?.();
    // A manual timeout abandons this connection while it may be suspended
    // below; its entries must not land or publish after a newer one's.
    const owner = generation;
    const entries: RemoteEntry[] = [];
    for (const entry of wire) {
      let bytes: Uint8Array;
      let blob = fromBase64(entry.data);
      const ref = readBlobRef(blob);
      if (ref) {
        if (!blobs) throw new FatalSyncError("This device can't download large changes.");
        blob = await blobs.get(ref);
      }
      try {
        bytes = await decryptBlob(key, entry.doc, blob);
      } catch {
        throw new FatalSyncError("Synced data could not be decrypted. Check your sync passphrase.");
      }
      entries.push({ seq: entry.seq, doc: entry.doc, bytes });
    }
    const stored = await store.cursor();
    if (owner !== generation) return;
    const cursor = Math.max(stored, ...entries.map((entry) => entry.seq));
    await store.applyRemote(entries, cursor);
    // Once written, open notes must still hear about it.
    onApplied?.(new Set(entries.map((entry) => entry.doc)));
    if (owner === generation && ready && status.state === "synced") setStatus({ lastSyncedAt: now() });
  }

  async function compact(doc: string, upTo: number) {
    // Read the cursor before the state: the state only grows, so it then
    // contains every entry the cursor vouches for.
    const cursor = await store.cursor();
    if (cursor < upTo) return;
    const state = await store.snapshot(doc);
    if (!state) {
      send({ t: "drop", doc });
      return;
    }
    // Native storage returns an empty buffer for an oversized snapshot.
    // Keep its incremental log. Format 1 adds a byte, 12-byte IV and 16-byte tag.
    if (!state.length || state.length + ENCRYPTED_BLOB_OVERHEAD > MAX_LARGE_BLOB_BYTES) return;
    const blob = await storable(await encryptBlob(key, doc, state));
    if (!blob) return;
    send({ t: "compact", doc, upTo: cursor, data: toBase64(blob) });
  }

  // The blob itself when it fits in the log, otherwise a reference to a copy
  // uploaded to the blob store; null when neither is possible.
  async function storable(blob: Uint8Array): Promise<Uint8Array | null> {
    if (blob.length > MAX_LARGE_BLOB_BYTES) throw new FatalSyncError("A note change is too large to sync.");
    if (blob.length <= MAX_BLOB_BYTES) return blob;
    if (!blobs) return null;
    const id = newBlobId();
    await blobs.put(id, blob);
    return makeBlobRef(id);
  }

  function schedulePush(delay = pushDelayMs) {
    if (!ready || inflight || pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = null;
      enqueue(push);
    }, delay);
  }

  async function finishUploads(attempt: NonNullable<typeof manualSync>, upload: () => Promise<string | null>) {
    let error: string | null;
    try {
      error = await upload();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }
    if (manualSync !== attempt) return;
    if (error) {
      setStatus({ state: "error", error });
      return;
    }
    attempt.waitingForUploads = false;
    enqueue(push);
  }

  async function push() {
    if (!ready || inflight || !socket) return;
    const current = socket;
    const outbox = await store.outbox(PUSH_BATCH_BYTES);
    if (socket !== current) return;
    if (outbox.length === 0) {
      if (manualSync?.waitingForUploads) return;
      if (manualSync?.finishUploads) {
        const upload = manualSync.finishUploads;
        manualSync.finishUploads = undefined;
        manualSync.waitingForUploads = true;
        void finishUploads(manualSync, upload);
        return;
      }
      if (status.state === "syncing") setStatus({ state: "synced", error: null, lastSyncedAt: now() });
      return;
    }

    // One blob per document, in the order documents first appear, so a new
    // module's vault entry still precedes its content. A deleted document
    // sends only the drop: its earlier changes would be dropped with it.
    const byDoc = new Map<string, Uint8Array[]>();
    const dropped = new Set<string>();
    for (const entry of outbox) {
      if (entry.bytes.length === 0) {
        dropped.add(entry.doc);
        byDoc.set(entry.doc, []);
        continue;
      }
      const list = byDoc.get(entry.doc) ?? [];
      list.push(entry.bytes);
      byDoc.set(entry.doc, list);
    }
    const entries: PushEntry[] = [];
    for (const [doc, updates] of byDoc) {
      if (dropped.has(doc)) {
        entries.push({ doc, drop: true });
        continue;
      }
      let encrypted: Uint8Array[] | null = null;
      if (merge && updates.length > 1) {
        const merged = await encryptBlob(key, doc, merge(updates));
        if (merged.length <= MAX_BLOB_BYTES) encrypted = [merged];
      }
      encrypted ??= await Promise.all(updates.map((update) => encryptBlob(key, doc, update)));
      for (const blob of encrypted) {
        const data = await storable(blob);
        if (!data) throw new FatalSyncError("A note change is too large to sync.");
        entries.push({ doc, data: toBase64(data) });
      }
    }
    if (socket !== current) return;
    const id = nextPushId++;
    inflight = { id, maxOutboxId: outbox[outbox.length - 1].id };
    setStatus({ state: "syncing" });
    send({ t: "push", id, entries });
  }

  function startPing(current: SyncSocket) {
    stopPing();
    awaitingPong = false;
    pingTimer = setInterval(() => {
      if (awaitingPong) {
        // No answer to the last ping: the connection is dead.
        current.close(4002, "ping timeout");
        current.onclose?.(4002, "ping timeout");
        return;
      }
      awaitingPong = true;
      current.send(PING);
    }, pingEveryMs);
  }

  function stopPing() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = null;
  }

  function disconnect() {
    generation += 1;
    if (pushTimer) clearTimeout(pushTimer);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    pushTimer = reconnectTimer = null;
    stopPing();
    const current = socket;
    socket = null;
    ready = false;
    inflight = null;
    current?.close(1000, "stopped");
  }

  function stopEngine() {
    running = false;
    disconnect();
  }

  function scheduleReconnect(delay?: number) {
    if (!running || reconnectTimer) return;
    attempts += 1;
    const wait = delay ?? Math.min(1000 * 2 ** (attempts - 1), 30_000) * (0.75 + Math.random() * 0.5);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      open();
    }, wait);
  }

  return {
    start(offline = false) {
      if (running) return;
      running = true;
      if (offline) setStatus({ state: "offline", error: null });
      else open();
    },
    stop() {
      stopEngine();
      setStatus({ state: "idle" });
    },
    // Local changes were written to the outbox.
    nudge() {
      schedulePush();
    },
    goOffline() {
      if (!running) return;
      disconnect();
      setStatus({ state: "offline", error: null });
    },
    syncNow(finishUploads?: () => Promise<string | null>) {
      if (manualSync) return;
      const timer = setTimeout(() => {
        // Invalidate the stalled socket so a retry starts from the durable cursor.
        disconnect();
        // A stalled store call may never settle; the next connection's work
        // must not queue behind it. Its own results are discarded by generation.
        chain = Promise.resolve();
        setStatus({ state: "error", error: "Sync timed out. Check your connection and try again." });
        // Background sync carries on with its usual backoff.
        scheduleReconnect();
      }, MANUAL_SYNC_TIMEOUT_MS);
      manualSync = { timer, finishUploads, waitingForUploads: false };
      if (!running) {
        this.start();
        return;
      }
      if (!socket) {
        this.reconnectNow();
        return;
      }
      if (!ready || status.state === "syncing") return;
      setStatus({ state: "syncing", error: null });
      enqueue(async () => {
        // The live socket accepts another hello to catch up from disk.
        if (inflight) return;
        ready = false;
        await hello();
      });
    },
    // The network came back or the app returned to the foreground.
    reconnectNow() {
      if (!running) return;
      if (socket) return;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      attempts = 0;
      open();
    },
    // Resolves once every queued server message has been handled.
    idle() {
      return chain;
    },
    status: () => status,
  };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
