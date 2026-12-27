import { DurableObject } from "cloudflare:workers";
import {
  CAPABILITY_PDF_OWNERSHIP_MOVES,
  CLOSE_OWNERSHIP_FENCE_CHANGED, CLOSE_SIGNED_OUT, CLOSE_POLICY,
  COMPACT_HINT_AFTER,
  MAX_BLOB_BYTES,
  MAX_FRAME_BYTES,
  OWNERSHIP_MOVES_PROTOCOL,
  PING,
  PONG,
  UPDATE_REQUIRED_MESSAGE,
  isSupportedProtocol,
  parseProtocolVersion,
  fromBase64,
  isValidDocId,
  readBlobRef,
  toBase64,
  type ClientMessage,
  type ServerMessage,
  type WireEntry,
  type VaultCapabilities,
} from "../../shared-ui/src/lib/sync/protocol";
import type { Env } from "./env";
import { blobKey, userPrefix } from "./storage";

const FRAME_TARGET_BYTES = 512 * 1024;
const HINT_CHECK_EVERY = 64;

type Attachment = { ready: boolean; version?: number; fence?: string; ownershipAware?: boolean };

export type KeyInfo = { salt: string; check: string };

// One per user. Holds the user's whole encrypted log and the live connections
// of their devices. Connections use WebSocket hibernation, so an idle device
// costs no Durable Object time; pings are answered without waking it.
export class Vault extends DurableObject<Env> {
  private sql: SqlStorage;
  private storedSinceHintCheck = 0;
  private accountDeleted: boolean;
  private objectWrites = new Set<Promise<Response>>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Only cheap, synchronous schema setup. No index on log(doc): every
    // index entry is a billed row write, while the rare scans that need one
    // (compaction, hints) are billed as row reads, a thousand times cheaper.
    this.sql.exec(`
      create table if not exists log (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        doc TEXT NOT NULL,
        data BLOB NOT NULL
      );
      create table if not exists snapshots (
        doc TEXT PRIMARY KEY,
        seq INTEGER NOT NULL,
        data BLOB NOT NULL
      );
      create table if not exists meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      create table if not exists legacy_object_writes (id TEXT PRIMARY KEY);
    `);
    this.accountDeleted = this.sql.exec("select 1 from meta where key = 'account_deleted'").toArray().length > 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  // Tokens issued before the cloud data was last deleted no longer work.
  private tokenAllowed(issuedAt: number, deleting = false) {
    if (this.accountDeleted && !deleting) return false;
    const row = this.sql.exec<{ value: string }>("select value from meta where key = 'revoked_before'").toArray()[0];
    return !row || issuedAt >= Number(row.value);
  }

  // The Worker routes by user id; remember it for R2 keys.
  private bind(userId: string) {
    this.sql.exec("insert into meta (key, value) values ('user', ?) on conflict(key) do nothing", userId);
  }

  private userId(): string | null {
    return this.sql.exec<{ value: string }>("select value from meta where key = 'user'").toArray()[0]?.value ?? null;
  }

  private ownershipState(): VaultCapabilities {
    const rows = this.sql.exec<{ key: string; value: string }>(
      "select key, value from meta where key in ('ownership_fence', 'ownership_head')",
    ).toArray();
    const id = rows.find(row => row.key === "ownership_fence")?.value;
    const head = rows.find(row => row.key === "ownership_head")?.value;
    return {
      // Enable enrollment only after the version that tracks legacy R2
      // writes is serving all requests. Existing fences always stay enforced.
      canEnable: this.env.PDF_OWNERSHIP_UPGRADES === "1",
      pending: id !== undefined && head === undefined,
      fence: id !== undefined && head !== undefined ? { id, head: Number(head) } : null,
    };
  }

  private protocolAllowed(version: unknown, fence?: string | null): boolean {
    const state = this.ownershipState();
    if (state.pending) return false;
    if (state.fence) return parseProtocolVersion(version) === OWNERSHIP_MOVES_PROTOCOL && fence === state.fence.id;
    return !fence && isSupportedProtocol(version) && parseProtocolVersion(version) !== OWNERSHIP_MOVES_PROTOCOL;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const userId = request.headers.get("X-User-Id");
    const issuedAt = Number(request.headers.get("X-Token-Iat"));
    if (!userId || !this.tokenAllowed(issuedAt)) return new Response("Sign in again", { status: 401 });
    this.bind(userId);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ ready: false } satisfies Attachment);
    const headers = new Headers();
    const protocol = request.headers.get("X-Selected-Protocol");
    if (protocol) headers.set("Sec-WebSocket-Protocol", protocol);
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (this.accountDeleted) return;
    if (typeof raw !== "string") return this.fail(ws, "Binary frames are not supported");
    if (raw.length > MAX_FRAME_BYTES) return this.fail(ws, "Frame too large", true);
    let message: ClientMessage;
    try {
      message = JSON.parse(raw);
    } catch {
      return this.fail(ws, "Invalid JSON", true);
    }
    try {
      switch (message.t) {
        case "hello":
          return this.hello(ws, message.cursor, message.v, message.fence, message.ownershipAware);
        case "push":
          return this.push(ws, message.id, message.entries);
        case "compact":
          return this.compact(ws, message.doc, message.upTo, message.data);
        case "drop":
          if (!this.isReady(ws)) return this.fail(ws, "Say hello first");
          if (!isValidDocId(message.doc)) return this.fail(ws, "Invalid document");
          return this.drop(message.doc);
        default:
          return this.fail(ws, "Unknown message");
      }
    } catch (error) {
      console.error("Vault message failed", error);
      return this.fail(ws, error instanceof Error ? error.message : "Server error");
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code === 1005 ? 1000 : code, reason);
    } catch {
      // Already closed.
    }
  }

  // Everything after the device's cursor, then "ready". It runs without
  // awaiting, so no push can land in the middle: once a socket is ready it has
  // every entry up to head, and later entries reach it as broadcasts, in order.
  private hello(ws: WebSocket, cursor: unknown, version: unknown, fence?: string, ownershipAware?: boolean) {
    if (!this.protocolAllowed(version, fence)) {
      return this.closeForFence(ws, ownershipAware === true);
    }
    const after = typeof cursor === "number" && Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
    const rows = this.sql.exec<{ seq: number; doc: string; data: ArrayBuffer }>(
      `select seq, doc, data from (
         select seq, doc, data from snapshots where seq > ?1
         union all
         select seq, doc, data from log where seq > ?1
       ) order by seq`,
      after,
    );
    let frame: WireEntry[] = [];
    let frameBytes = 0;
    let head = after;
    for (const row of rows) {
      if (frameBytes >= FRAME_TARGET_BYTES) {
        // Snapshots can share a cursor with other snapshots or a log entry.
        // Clients persist the maximum sequence in each frame. If the group
        // continues, checkpoint just before it so reconnect replays the
        // whole group (Yjs updates are idempotent), even on older clients.
        for (let i = frame.length - 1; i >= 0 && frame[i].seq === row.seq; i--) {
          frame[i].seq = row.seq - 1;
        }
        this.send(ws, { t: "entries", entries: frame });
        frame = [];
        frameBytes = 0;
      }
      const data = toBase64(new Uint8Array(row.data));
      frame.push({ seq: row.seq, doc: row.doc, data });
      frameBytes += data.length;
      head = Math.max(head, row.seq);
    }
    if (frame.length > 0) this.send(ws, { t: "entries", entries: frame });
    ws.serializeAttachment({ ready: true, version: parseProtocolVersion(version)!, fence, ownershipAware: ownershipAware === true } satisfies Attachment);
    this.send(ws, { t: "ready", head: Math.max(head, this.head()) });
    this.hintCompaction(ws);
  }

  private push(ws: WebSocket, id: unknown, entries: unknown) {
    if (!this.isReady(ws)) return this.fail(ws, "Say hello first");
    if (typeof id !== "number" || !Array.isArray(entries) || entries.length === 0) {
      return this.fail(ws, "Invalid push");
    }
    type Decoded = { doc: string; drop: true } | { doc: string; bytes: Uint8Array; data: string };
    const decoded: Decoded[] = [];
    for (const entry of entries) {
      if (!isValidDocId(entry?.doc)) return this.fail(ws, "Invalid entry");
      if (entry.drop === true) {
        decoded.push({ doc: entry.doc, drop: true });
        continue;
      }
      if (typeof entry.data !== "string") return this.fail(ws, "Invalid entry");
      const bytes = fromBase64(entry.data);
      if (bytes.length === 0 || bytes.length > MAX_BLOB_BYTES) return this.fail(ws, "Entry too large");
      decoded.push({ doc: entry.doc, bytes, data: entry.data });
    }

    // Synchronous writes without an await in between commit together.
    const stored: WireEntry[] = [];
    for (const entry of decoded) {
      if ("drop" in entry) {
        this.drop(entry.doc);
        continue;
      }
      const seq = this.sql
        .exec<{ seq: number }>("insert into log (doc, data) values (?, ?) returning seq", entry.doc, entry.bytes)
        .one().seq;
      stored.push({ seq, doc: entry.doc, data: entry.data });
    }

    if (stored.length > 0) {
      for (const other of this.ctx.getWebSockets()) {
        if (other !== ws && this.isReady(other)) this.send(other, { t: "entries", entries: stored });
      }
    }
    this.send(ws, { t: "ack", id, seq: stored.at(-1)?.seq ?? this.head() });

    this.storedSinceHintCheck += stored.length;
    if (this.storedSinceHintCheck >= HINT_CHECK_EVERY) {
      this.storedSinceHintCheck = 0;
      this.hintCompaction(ws);
    }
  }

  // Replaces the document's log entries up to `upTo` with one snapshot. The
  // device vouches that the snapshot contains all of them: its cursor is at
  // least `upTo`. Extra, not yet pushed changes in it are harmless, because
  // applying an update twice changes nothing.
  private compact(ws: WebSocket, doc: unknown, upTo: unknown, data: unknown) {
    if (!this.isReady(ws)) return this.fail(ws, "Say hello first");
    if (!isValidDocId(doc) || typeof upTo !== "number" || typeof data !== "string") {
      return this.fail(ws, "Invalid compaction");
    }
    const bytes = fromBase64(data);
    if (bytes.length === 0 || bytes.length > MAX_BLOB_BYTES) return this.fail(ws, "Snapshot too large");
    if (upTo > this.head()) return this.fail(ws, "Snapshot is ahead of the log");
    const existing = this.sql
      .exec<{ seq: number; data: ArrayBuffer }>("select seq, data from snapshots where doc = ?", doc)
      .toArray()[0];
    if (existing && existing.seq >= upTo) {
      this.deleteBlobs([bytes]);
      return;
    }
    const replaced = [
      ...(existing ? [existing.data] : []),
      ...this.sql
        .exec<{ data: ArrayBuffer }>("select data from log where doc = ? and seq <= ? and length(data) = 33", doc, upTo)
        .toArray()
        .map((row) => row.data),
    ];
    this.sql.exec(
      "insert into snapshots (doc, seq, data) values (?1, ?2, ?3) on conflict(doc) do update set seq = ?2, data = ?3",
      doc,
      upTo,
      bytes,
    );
    this.sql.exec("delete from log where doc = ? and seq <= ?", doc, upTo);
    this.deleteBlobs(replaced.map((data) => new Uint8Array(data)));
  }

  private drop(doc: string) {
    const blobs = this.sql
      .exec<{ data: ArrayBuffer }>(
        "select data from log where doc = ?1 and length(data) = 33 union all select data from snapshots where doc = ?1",
        doc,
      )
      .toArray()
      .map((row) => new Uint8Array(row.data));
    this.sql.exec("delete from log where doc = ?", doc);
    this.sql.exec("delete from snapshots where doc = ?", doc);
    this.deleteBlobs(blobs);
  }

  // Removes the R2 objects that entries no longer in the log referred to.
  private deleteBlobs(entries: Uint8Array[]) {
    const userId = this.userId();
    if (!userId) return;
    const keys = entries.flatMap((bytes) => {
      const id = readBlobRef(bytes);
      return id ? [blobKey(userId, id)] : [];
    });
    if (keys.length === 0) return;
    this.ctx.waitUntil(this.env.FILES.delete(keys).catch((error) => console.error("Blob cleanup failed", error)));
  }

  private hintCompaction(ws: WebSocket) {
    const busy = this.sql
      .exec<{ doc: string; upTo: number }>(
        "select doc, max(seq) as upTo from log group by doc having count(*) >= ?",
        COMPACT_HINT_AFTER,
      )
      .toArray();
    for (const { doc, upTo } of busy) this.send(ws, { t: "compact-hint", doc, upTo });
  }

  private head(): number {
    return this.sql
      .exec<{ head: number }>(
        "select max(coalesce((select max(seq) from log), 0), coalesce((select max(seq) from snapshots), 0)) as head",
      )
      .one().head;
  }

  private isReady(ws: WebSocket) {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    // A released v2 attachment stays valid on unfenced vaults, including
    // across hibernation. An older attachment without a version is refused.
    if (attachment?.ready && !this.protocolAllowed(attachment.version, attachment.fence)) {
      this.closeForFence(ws, attachment.ownershipAware);
      return false;
    }
    return attachment?.ready === true;
  }

  private closeForFence(ws: WebSocket, ownershipAware?: boolean) {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (this.ownershipState().pending) {
      this.fail(ws, "PDF move upgrade is in progress. Retry shortly.");
      ws.close(1013, "PDF move upgrade is in progress");
      return;
    }
    if (ownershipAware) ws.close(CLOSE_OWNERSHIP_FENCE_CHANGED, "The vault's sync requirements changed");
    else this.fail(ws, UPDATE_REQUIRED_MESSAGE, true);
  }

  private send(ws: WebSocket, message: ServerMessage) {
    try {
      ws.send(JSON.stringify(message));
    } catch {
      // The socket closed meanwhile; the device catches up when it reconnects.
    }
  }

  private fail(ws: WebSocket, message: string, fatal = false) {
    this.send(ws, { t: "error", message, fatal });
    if (fatal) ws.close(CLOSE_POLICY, message.slice(0, 100));
  }

  // Checks a token for the HTTP routes; false once it has been revoked.
  async authorize(userId: string, issuedAt: number): Promise<boolean> {
    if (!this.tokenAllowed(issuedAt)) return false;
    this.bind(userId);
    return true;
  }

  // Encryption parameters: a random salt and a value encrypted with the
  // derived key, so a new device can tell whether a passphrase is right. The
  // first device to set them wins; others must use what is stored.
  async getKeyInfo(): Promise<KeyInfo | null> {
    return this.keyInfo();
  }

  private keyInfo(): KeyInfo | null {
    const row = this.sql.exec<{ value: string }>("select value from meta where key = 'key'").toArray()[0];
    return row ? (JSON.parse(row.value) as KeyInfo) : null;
  }

  async setKeyInfo(info: KeyInfo, issuedAt: number): Promise<KeyInfo | null> {
    if (!this.tokenAllowed(issuedAt)) return null;
    const existing = this.keyInfo();
    if (existing) return existing;
    this.sql.exec("insert into meta (key, value) values ('key', ?)", JSON.stringify(info));
    return info;
  }

  async getCapabilities(): Promise<VaultCapabilities> {
    return this.ownershipState();
  }

  async enableCapability(capability: string, issuedAt: number, version: unknown): Promise<Response> {
    if (!this.tokenAllowed(issuedAt)) return Response.json({ error: "Sign in again" }, { status: 401 });
    if (capability !== CAPABILITY_PDF_OWNERSHIP_MOVES) {
      return Response.json({ error: "Unknown capability" }, { status: 400 });
    }
    if (parseProtocolVersion(version) !== OWNERSHIP_MOVES_PROTOCOL) {
      return Response.json({ error: UPDATE_REQUIRED_MESSAGE }, { status: 426 });
    }
    const state = this.ownershipState();
    if (state.fence) return Response.json(state);
    if (!state.pending && !state.canEnable) {
      return Response.json({ error: "This server has not opened PDF move upgrades." }, { status: 409 });
    }

    // Set the write barrier before yielding. Replay, push, compaction and new
    // object writes all check this durable state. No receipt exists yet.
    const barrier = this.sql.exec<{ value: string }>(
      `insert into meta (key, value) values ('ownership_fence', ?)
       on conflict(key) do update set value = meta.value returning value`,
      crypto.randomUUID(),
    ).one().value;
    if (this.objectWrites.size > 0) await Promise.allSettled(this.objectWrites);
    if (!this.tokenAllowed(issuedAt)) return Response.json({ error: "Sign in again" }, { status: 401 });

    const current = this.ownershipState();
    if (current.fence) return Response.json(current);
    // A failed or interrupted transfer leaves its intent in place. Withhold
    // activation and lift only this attempt's barrier so legacy sync can resume.
    if (this.sql.exec("select 1 from legacy_object_writes limit 1").toArray().length > 0) {
      this.sql.exec("delete from meta where key = 'ownership_fence' and value = ?", barrier);
      return Response.json({ error: "A pre-upgrade file transfer has no completion receipt. PDF moves are still disabled." }, { status: 409 });
    }
    this.sql.exec(
      `insert into meta (key, value) select 'ownership_head', ?
       from meta where key = 'ownership_fence' and value = ?`,
      String(this.head()),
      barrier,
    );
    const activated = this.ownershipState();
    if (!activated.fence) {
      return Response.json({ error: "The PDF move upgrade was interrupted. Try again." }, { status: 409 });
    }
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as Attachment | null;
      this.closeForFence(ws, attachment?.ownershipAware);
    }
    return Response.json(activated);
  }

  async putObject(
    key: string,
    marker: string | null,
    request: Request,
    maxBytes: number,
    issuedAt: number,
    version: unknown,
    fence: string | null,
  ): Promise<Response> {
    return this.mutateObject(issuedAt, version, fence, true, async () => {
      if (marker && await this.env.FILES.head(marker)) return Response.json({ error: "File permanently deleted" }, { status: 410 });
      const length = Number(request.headers.get("Content-Length"));
      if (!Number.isFinite(length) || length <= 0) return Response.json({ error: "Content-Length is required" }, { status: 411 });
      if (length > maxBytes) return Response.json({ error: "Too large" }, { status: 413 });
      if (!request.body) return Response.json({ error: "Empty body" }, { status: 400 });
      await this.env.FILES.put(key, request.body);
      return Response.json({ ok: true });
    });
  }

  async deleteFile(key: string, marker: string, issuedAt: number, version: unknown, fence: string | null): Promise<Response> {
    return this.mutateObject(issuedAt, version, fence, false, async () => {
      // Publish permanence before removing bytes, including on a retry.
      await this.env.FILES.put(marker, new Uint8Array());
      await this.env.FILES.delete(key);
      return Response.json({ ok: true });
    });
  }

  private async mutateObject(
    issuedAt: number, version: unknown, fence: string | null, legacyUpload: boolean,
    mutate: () => Promise<Response>,
  ): Promise<Response> {
    if (!this.tokenAllowed(issuedAt)) return Response.json({ error: "Sign in again" }, { status: 401 });
    const state = this.ownershipState();
    if (state.pending) return Response.json({ error: "PDF move upgrade is in progress. Retry shortly." }, {
      status: 503, headers: { "Retry-After": "1" },
    });
    // Released headerless uploads still work on unaffected vaults.
    if (!(legacyUpload && !fence && !state.pending && !state.fence) && !this.protocolAllowed(version, fence)) {
      return Response.json({ error: UPDATE_REQUIRED_MESSAGE }, { status: 426 });
    }
    const id = state.fence ? null : crypto.randomUUID();
    if (id) this.sql.exec("insert into legacy_object_writes (id) values (?)", id);
    const write = (async () => {
      // Make the intent durable before issuing an external R2 mutation.
      // A rejected transfer does not prove which mutations reached R2.
      if (id) await this.ctx.storage.sync();
      const response = await mutate();
      if (id) this.sql.exec("delete from legacy_object_writes where id = ?", id);
      return response;
    })();
    this.objectWrites.add(write);
    this.ctx.waitUntil(write.catch(() => {}));
    try {
      return await write;
    } finally {
      this.objectWrites.delete(write);
    }
  }

  // Wiping keeps the account and permits sign-in with a fresh token.
  async wipe(issuedAt: number): Promise<boolean> {
    if (!this.tokenAllowed(issuedAt)) return false;
    const userId = this.userId();
    this.sql.exec("delete from log; delete from snapshots; delete from meta where key <> 'user';");
    this.sql.exec("insert into meta (key, value) values ('revoked_before', ?)", String(Date.now() + 1));
    this.closeConnections();
    if (userId) await this.purgeObjects(userId);
    return true;
  }

  async deleteAccount(userId: string, issuedAt: number): Promise<boolean> {
    if (!this.tokenAllowed(issuedAt, true)) return false;
    if (!this.accountDeleted) {
      // Keep a tombstone on this opaque vault ID. Only deletion retries may
      // use a token from this account, subject to any earlier wipe revocation.
      this.sql.exec(`
        insert into meta (key, value) values ('account_deleted', '1');
        delete from log;
        delete from snapshots;
        delete from meta where key not in ('account_deleted', 'revoked_before');
      `);
      this.accountDeleted = true;
      this.closeConnections();
    }
    // Anything admitted before the tombstone must finish before we list R2.
    await Promise.allSettled(this.objectWrites);
    await this.purgeObjects(userId);
    return true;
  }

  private closeConnections() {
    for (const ws of this.ctx.getWebSockets()) ws.close(CLOSE_SIGNED_OUT, "Cloud data was deleted");
  }

  private async purgeObjects(userId: string) {
    const prefix = userPrefix(userId);
    let cursor: string | undefined;
    do {
      const listing = await this.env.FILES.list({ prefix, cursor });
      if (listing.objects.length > 0) await this.env.FILES.delete(listing.objects.map((object) => object.key));
      cursor = listing.truncated ? listing.cursor : undefined;
    } while (cursor);
  }
}
