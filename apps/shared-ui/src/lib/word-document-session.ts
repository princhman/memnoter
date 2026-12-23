import { fromBase64, toBase64 } from "./base64";
import { createStore } from "@tanstack/react-store";
import { toast } from "sonner";
import { listDocuments, resolveDocumentConflict, publishDocument, readDocumentContent, saveDocumentContent, STALE_DOCUMENT_CONTENT, type DocumentRecord } from "./documents";
import { registerWriteParticipant } from "./write-lifecycle";
import { queryClient } from "./query-client";

type Snapshot = { bytes: Uint8Array | null; revision: number; downloading: boolean; pending: boolean; error: string | null };
type SaveMode = "background" | "immediate";
type SerializedDocument = ArrayBuffer | { bytes: ArrayBuffer; acknowledge: () => boolean };
type Serializer = (mode: SaveMode) => Promise<SerializedDocument | null>;
const sessions = new Map<string, WordDocumentSession>();
export const wordDocumentSaveStatusStore = createStore<{ pending: number; failing: boolean; lastError: string | null; attemptStartedAt: number | null }>({ pending: 0, failing: false, lastError: null, attemptStartedAt: null });
function status() { const pending = [...sessions.values()].filter(session => session.snapshot.pending); wordDocumentSaveStatusStore.setState(() => ({ pending: pending.length, failing: pending.some(session => session.snapshot.error !== null), lastError: pending.find(session => session.snapshot.error)?.snapshot.error ?? null, attemptStartedAt: [...sessions.values()].reduce<number | null>((first, session) => session.attemptStartedAt === null ? first : first === null ? session.attemptStartedAt : Math.min(first, session.attemptStartedAt), null) })); }
export async function retryWordDocumentSaves() { await Promise.all([...sessions.values()].map(session => session.flush(true))); }
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
let suspended = false;
class WordDocumentSession {
  snapshot: Snapshot = { bytes: null, revision: 0, downloading: true, pending: false, error: null };
  bytesContentId: string | null = null;
  supersededContentIds = new Set<string>();
  listeners = new Set<() => void>();
  record: DocumentRecord;
  deferredRecord: DocumentRecord | null = null;
  conflict: DocumentRecord | null = null;
  attempts = 0;
  retry: ReturnType<typeof setTimeout> | undefined;
  eviction: ReturnType<typeof setTimeout> | undefined;
  serializer: Serializer | null = null;
  hasPendingChanges: (() => boolean) | null = null;
  isComposing: (() => boolean) | null = null;
  detachedCapture: { generation: number; promise: ReturnType<Serializer> } | null = null;
  private retryCapture: Serializer | null = null;
  private lastSavedId: string | null = null;
  generation = 0;
  savedGeneration = 0;
  unpublished = false;
  serialized: { generation: number; bytes: ArrayBuffer } | null = null;
  saving: Promise<boolean> | null = null;
  attemptStartedAt: number | null = null;
  loading: Promise<void> | null = null;
  timer: ReturnType<typeof setTimeout> | undefined;
  idle: ReturnType<typeof setTimeout> | undefined;
  epoch = 0;
  serializerDuration = 0;
  maximum: ReturnType<typeof setTimeout> | undefined;
  quietIdle: number | undefined;
  hardIdle: number | undefined;
  cancelIdle() {
    if (typeof window.cancelIdleCallback === "function") {
      if (this.quietIdle !== undefined) window.cancelIdleCallback(this.quietIdle);
      if (this.hardIdle !== undefined) window.cancelIdleCallback(this.hardIdle);
    }
    this.quietIdle = this.hardIdle = undefined;
  }
  backgroundFlush(hard = false) {
    if (typeof window.requestIdleCallback !== "function") { void this.flush(false, "background"); return; }
    const callback = () => {
      if (hard) this.hardIdle = undefined; else this.quietIdle = undefined;
      void this.flush(false, "background");
    };
    const handle = window.requestIdleCallback(callback, { timeout: 1000 });
    if (hard) this.hardIdle = handle; else this.quietIdle = handle;
  }
  serialize(serializer: Serializer, mode: SaveMode = "immediate") {
    const started = performance.now();
    // Start immediately: detach must capture before React destroys the view.
    try {
      return Promise.resolve(serializer(mode)).finally(() => { this.serializerDuration = mode === "background" ? 0 : performance.now() - started; });
    } catch (error) {
      this.serializerDuration = mode === "background" ? 0 : performance.now() - started;
      return Promise.reject(error);
    }
  }
  readonly originalId: string;
  constructor(record: DocumentRecord) { this.record = record; this.originalId = record.id; }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); this.release(); }; };
  update(patch: Partial<Snapshot>) {
    const next = { ...this.snapshot, ...patch };
    const before = this.snapshot;
    if (next.bytes === before.bytes && next.revision === before.revision && next.downloading === before.downloading && next.pending === before.pending && next.error === before.error) return;
    this.snapshot = next; this.listeners.forEach(fn => fn()); status();
  }
  adopt(record: DocumentRecord) { this.record = record; this.bytesContentId = record.contentId; void queryClient.invalidateQueries({ queryKey: ["documents"] }); }
  async refresh(record: DocumentRecord): Promise<void> {
    if (record.id !== this.record.id) return;
    if (this.conflict && !this.snapshot.pending && !this.hasPendingChanges?.() && record.available) {
      this.deferredRecord = record;
      await this.flush(true);
      return;
    }
    if (this.snapshot.pending || this.conflict || this.hasPendingChanges?.()) { this.deferredRecord = record; return; }
    this.deferredRecord = null;
    if (this.snapshot.bytes && this.record.contentId === record.contentId && !this.snapshot.downloading) { this.record = record; return; }
    if (this.loading) { await this.loading; if (this.record.contentId !== record.contentId) return this.refresh(record); return; }
    // List metadata never authorizes overwriting bytes this view has not read.
    // A mounted format may keep accepting input while a remote ZIP downloads.
    if (!this.snapshot.bytes) this.record = record;
    const quiet = this.snapshot.bytes !== null && record.available && this.supersededContentIds.has(record.contentId);
    if (!quiet) this.update({ downloading: true });
    if (!record.available) { this.deferredRecord = record; return; }
    const epoch = this.epoch;
    this.loading = (async () => {
      try {
        performance.mark("document:read-start");
        // A read can capture old bytes before an in-flight local save is
        // acknowledged. Content hashes are unordered: validate again rather
        // than publishing a response overtaken by an accepted receipt.
        const readCurrent = async () => {
          let receipt, content;
          do {
            receipt = this.bytesContentId;
            content = await readDocumentContent({ id: record.id });
          } while (epoch === this.epoch && record.id === this.record.id && receipt !== this.bytesContentId);
          return content;
        };
        let content = await readCurrent();
        performance.mark("document:read-end");
        if (epoch !== this.epoch || record.id !== this.record.id) return;
        if (quiet && content.contentId !== this.bytesContentId && !this.snapshot.pending && !this.hasPendingChanges?.()) {
          // A superseded hash can also be a real remote revision. Close input
          // before loading its replacement, just as for a new receipt.
          this.update({ downloading: true });
          content = await readCurrent();
          if (epoch !== this.epoch || record.id !== this.record.id) return;
        }
        if (this.snapshot.pending || this.hasPendingChanges?.()) { this.deferredRecord = { ...record, contentId: content.contentId }; this.update({ downloading: false }); return; }
        const unchanged = this.snapshot.bytes !== null && this.bytesContentId === content.contentId;
        this.record = { ...record, contentId: content.contentId };
        this.bytesContentId = content.contentId;
        const bytes = unchanged ? null : fromBase64(content.base64);
        performance.mark("document:decode-end");
        this.update(unchanged ? { downloading: false, error: null } : { bytes, revision: this.snapshot.revision + 1, downloading: false, error: null });
      } catch (error) { if (epoch === this.epoch && record.id === this.record.id) this.update({ downloading: false, error: message(error) }); }
    })().finally(() => {
      if (epoch === this.epoch && record.id !== this.record.id) this.update({ downloading: false });
      this.loading = null;
      this.release();
    });
    await this.loading;
  }
  attach(serializer: Serializer, hasPendingChanges?: () => boolean, loadedBytes = this.snapshot.bytes, isComposing?: () => boolean) {
    clearTimeout(this.eviction);
    if (!this.serializer && this.snapshot.pending && (this.saving || this.detachedCapture)) return false;
    if (this.serializer && this.serializer !== serializer) return false;
    if (!this.serializer && (loadedBytes !== this.snapshot.bytes || (this.snapshot.pending && this.serialized?.generation !== this.generation))) return false;
    this.serializer = serializer;
    this.hasPendingChanges = hasPendingChanges ?? null;
    this.isComposing = isComposing ?? null;
    return true;
  }
  change(serializer?: Serializer) {
    if (serializer && this.serializer !== serializer) return;
    // Notifications describe edits already accepted by the engine. The view
    // blocks new input at admission; draining must still count delayed notices.
    if (suspended) return;
    this.generation++;
    this.update({ pending: true });
    clearTimeout(this.timer); clearTimeout(this.idle);
    if (this.quietIdle !== undefined && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(this.quietIdle);
    this.quietIdle = undefined;
    const delay = Math.min(10000, Math.max(1500, 15 * this.serializerDuration));
    this.timer = setTimeout(() => this.backgroundFlush(), delay);
    // Leave one second for the idle callback's timeout, even under continuous typing.
    this.maximum ??= setTimeout(() => this.backgroundFlush(true), 29000);
    this.idle = setTimeout(() => { void this.flush(true, "background"); }, 15000);
  }
  // Start serialization before React destroys the editor; the session owns the
  // resulting bytes and write even after its view has gone away.
  detach(serializer?: Serializer, captureSnapshot?: () => Serializer | null) {
    if (serializer && this.serializer !== serializer) return Promise.resolve(true);
    // Dirty canonical state may precede a host change notification, including
    // edits made while an earlier serialization is still in flight.
    if (this.hasPendingChanges?.()) { this.generation++; this.update({ pending: true }); }
    if (this.serializer && this.generation > this.savedGeneration) {
      // Retain a retryable snapshot, not just the first serialization promise.
      // The mounted editor will no longer be available on retry.
      // Other adapters dispose their live serializers immediately on detach.
      // Only a snapshot factory can promise a retry after that teardown.
      try { this.retryCapture = captureSnapshot?.() ?? null; }
      catch { this.retryCapture = null; }
      const promise = this.serialize(this.retryCapture ?? this.serializer);
      void promise.catch(() => {});
      this.detachedCapture = { generation: this.generation, promise };
    }
    this.serializer = null; this.hasPendingChanges = null; this.isComposing = null;
    // A waiting pane must reload the latest snapshot before taking the lease.
    this.update({ revision: this.snapshot.revision + 1 });
    return this.flush(true);
  }
  release() {
    clearTimeout(this.eviction);
    if (this.serializer || this.listeners.size || this.snapshot.pending || this.unpublished) return;
    this.eviction = setTimeout(() => {
      if (!this.serializer && !this.listeners.size && !this.snapshot.pending && !this.saving && !this.loading) {
        sessions.delete(this.originalId);
        this.serialized = null;
        this.snapshot = { ...this.snapshot, bytes: null };
      }
    }, 60000);
  }
  async flushForDownload() {
    // Conflict recovery can reload the remote original before flush returns.
    // Keep the receipt for the edits visible when Download was requested.
    const before = this.savedGeneration;
    const visibleId = (this.conflict ?? this.record).id;
    if (!await this.flush()) throw new Error(this.snapshot.error ?? "Could not save document");
    return this.savedGeneration !== before && this.lastSavedId ? this.lastSavedId : visibleId;
  }
  flush(publish = false, mode: SaveMode = "immediate"): Promise<boolean> {
    if (mode === "background" && this.isComposing?.()) return Promise.resolve(false);
    if (publish) { clearTimeout(this.idle); this.idle = undefined; }
    clearTimeout(this.timer); clearTimeout(this.retry); clearTimeout(this.maximum); this.maximum = undefined; this.cancelIdle();
    if (this.saving) return this.saving.then(ok => ok || this.detachedCapture ? this.flush(publish, mode) : false);
    if (suspended) return Promise.resolve(!this.snapshot.pending);
    // A visibility flush isn't a successful read. Keep the load error and Retry.
    if (this.snapshot.error && !this.snapshot.bytes && !this.snapshot.pending && !this.unpublished) return Promise.resolve(true);
    if (this.generation === this.savedGeneration && this.hasPendingChanges?.()) {
      this.generation++; this.update({ pending: true });
    }
    const epoch = this.epoch;
    const detached = this.detachedCapture;
    this.detachedCapture = null;
    const generation = detached?.generation ?? this.generation;
    const capture = this.serializer ?? this.retryCapture;
    this.attemptStartedAt = Date.now(); status();
    this.saving = (async () => {
      try {
        let acknowledge: (() => boolean) | undefined;
        const captured = detached?.promise ?? (generation > this.savedGeneration && capture ? this.serialize(capture, mode) : null);
        if (captured) {
          const result = await captured;
          if (epoch !== this.epoch) return true;
          if (!result) throw new Error("Document serialization failed. Keep the document open and retry.");
          if (generation === this.generation) this.retryCapture = null;
          const bytes = "bytes" in result ? result.bytes : result;
          if ("bytes" in result) acknowledge = result.acknowledge;
          this.serialized = { generation, bytes };
          this.update({ bytes: new Uint8Array(bytes), ...(!this.serializer ? { revision: this.snapshot.revision + 1 } : {}) });
        }
        if (epoch !== this.epoch) return true;
        if (this.serialized && this.serialized.generation > this.savedGeneration) {
          const local = this.serialized;
          const target = this.conflict ?? this.record;
          let bytesBase64 = toBase64(new Uint8Array(local.bytes));
          let saved: DocumentRecord;
          try {
            saved = await persist(() => saveDocumentContent({ id: target.id, bytesBase64, expectedContentId: target.contentId }));
          } catch (error) {
            if (!message(error).includes(STALE_DOCUMENT_CONTENT)) throw error;
            saved = await persist(() => resolveDocumentConflict({ id: target.id, bytesBase64, expectedContentId: target.contentId }));
            toast("Your edits were kept in a conflicted copy", { id: `word-conflict-${this.originalId}` });
          } finally {
            // Publishing may wait on the network; keep only binary bytes for retry.
            bytesBase64 = "";
          }
          if (epoch !== this.epoch) return true;
          if (saved.id !== this.record.id) this.conflict = saved;
          else {
            if (saved.contentId !== this.record.contentId) this.supersededContentIds.add(this.record.contentId);
            this.adopt(saved);
          }
          this.lastSavedId = saved.id;
          this.savedGeneration = local.generation;
          // Serialization is not a storage receipt. Folio also checks the
          // session identity, composition state and revision before clearing.
          if (local.generation === this.generation && capture === this.serializer) acknowledge?.();
          this.unpublished = true;
          this.update({ bytes: new Uint8Array(local.bytes), ...(!this.serializer ? { revision: this.snapshot.revision + 1 } : {}) });
        }

        if ((publish || this.conflict) && this.unpublished) {
          const target = this.conflict ?? this.record;
          try {
            const saved = await persist(() => publishDocument({ id: target.id, expectedContentId: target.contentId }));
            if (this.conflict) this.conflict = saved; else this.adopt(saved);
          } catch (error) {
            if (!message(error).includes(STALE_DOCUMENT_CONTENT)) throw error;
            // Our save succeeded, but sync replaced the row before publication.
            // Keep its receipt so later typing is recovered as a conflicted copy.
            void queryClient.invalidateQueries({ queryKey: ["documents"] });
          }
          this.unpublished = false;
        }
        if (this.conflict && this.deferredRecord?.available !== false && this.generation === this.savedGeneration && !this.hasPendingChanges?.()) {
          try {
            const remote = await readDocumentContent({ id: this.record.id });
            if (this.generation === this.savedGeneration && !this.hasPendingChanges?.()) {
              this.adopt({ ...this.record, contentId: remote.contentId });
              this.conflict = null;
              this.deferredRecord = null;
              this.update({ bytes: fromBase64(remote.base64), revision: this.snapshot.revision + 1, downloading: false });
            }
          } catch (error) {
            if (message(error) !== "Document not found") throw error;
            const recovery = this.conflict;
            if (!recovery) throw error;
            const records = await listDocuments();
            if (records.some(record => record.id === this.record.id) || !records.some(record => record.id === recovery.id)) throw error;
            // The original module was deleted. Continue against the saved copy's
            // receipt, keeping the current editor and any newer typing intact.
            this.adopt(recovery);
            this.conflict = null;
            this.deferredRecord = null;
          }
        }
        // Canonical edits (including IME composition) can precede their host
        // notification while a write, publish or recovery read is in flight.
        if (this.generation === this.savedGeneration && this.hasPendingChanges?.()) this.generation++;
        if (this.generation > this.savedGeneration && !this.serializer && !this.detachedCapture) throw new Error("Pending document edits could not be serialized. Reopen the document and retry.");
        this.attempts = 0;
        this.update({ pending: this.generation > this.savedGeneration, error: null });
        return true;
      } catch (error) {
        this.update({ error: message(error), pending: true });
        this.retry = setTimeout(() => { void this.flush(true); }, Math.min(500 * 2 ** Math.min(this.attempts++, 6), 30000));
        return false;
      }
    })().finally(() => {
      this.saving = null;
      // A replacement view can mount before the old layout-effect cleanup.
      // Retry ownership after the detached capture and its write have finished,
      // even when no snapshot field changed during a clean close.
      if (!this.serializer && !this.snapshot.pending) this.listeners.forEach(listener => listener());
      this.attemptStartedAt = null; status();
      if (!this.snapshot.pending && this.deferredRecord) {
        const record = this.deferredRecord; this.deferredRecord = null;
        void this.refresh(record);
      }
      this.release();
    });
    return this.saving.then(ok => ok && publish && this.generation > this.savedGeneration ? this.flush(publish, mode) : ok);
  }
  discard() { this.epoch++; this.supersededContentIds.clear(); this.attemptStartedAt = null; clearTimeout(this.maximum); this.maximum = undefined; this.cancelIdle(); clearTimeout(this.timer); clearTimeout(this.idle); this.serializer = null; this.hasPendingChanges = null; this.isComposing = null; this.detachedCapture = null; this.retryCapture = null; this.lastSavedId = null; this.serialized = null; this.generation = this.savedGeneration = 0; this.unpublished = false; this.deferredRecord = null; this.conflict = null; clearTimeout(this.retry); clearTimeout(this.eviction); this.update({ bytes: null, pending: false, error: null, downloading: true }); }
}
const persist = registerWriteParticipant({
  flush: async () => (await Promise.all([...sessions.values()].map(session => session.flush(true)))).every(Boolean),
  suspend: async () => { await Promise.all([...sessions.values()].map(session => session.saving)); suspended = true; },
  resume: () => { suspended = false; },
  discard: () => { sessions.forEach(session => session.discard()); },
});
export function openWordDocument(record: DocumentRecord) {
  let session = sessions.get(record.id);
  if (!session) { session = new WordDocumentSession(record); sessions.set(record.id, session); }
  return session;
}
