import { createStore } from "@tanstack/react-store";
import { toast } from "sonner";
import { addDocumentBytes, publishDocument, readDocumentContent, saveDocumentContent, STALE_DOCUMENT_CONTENT, type DocumentRecord } from "./documents";
import { assertWritable, registerWriteParticipant } from "./write-lifecycle";
import { queryClient } from "./query-client";

type Snapshot = { bytes: Uint8Array | null; revision: number; downloading: boolean; pending: boolean; error: string | null };
type Serializer = () => Promise<ArrayBuffer | null>;
const sessions = new Map<string, WordDocumentSession>();
export const wordDocumentSaveStatusStore = createStore<{ pending: number; failing: boolean; lastError: string | null }>({ pending: 0, failing: false, lastError: null });
function status() { const pending = [...sessions.values()].filter(session => session.snapshot.pending); wordDocumentSaveStatusStore.setState(() => ({ pending: pending.length, failing: pending.some(session => session.snapshot.error !== null), lastError: pending.find(session => session.snapshot.error)?.snapshot.error ?? null })); }
export async function retryWordDocumentSaves() { await Promise.all([...sessions.values()].map(session => session.flush(true))); }
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const decodeWordBytes = (base64: string) => Uint8Array.from(atob(base64), char => char.charCodeAt(0));
function encode(bytes: ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 16384) binary += String.fromCharCode(...view.subarray(i, i + 16384));
  return btoa(binary);
}
let suspended = false;
class WordDocumentSession {
  snapshot: Snapshot = { bytes: null, revision: 0, downloading: true, pending: false, error: null };
  listeners = new Set<() => void>();
  record: DocumentRecord;
  known = new Set<string>();
  serializer: Serializer | null = null;
  detachedCapture: { generation: number; promise: Promise<ArrayBuffer | null> } | null = null;
  generation = 0;
  savedGeneration = 0;
  unpublished = false;
  serialized: { generation: number; bytes: ArrayBuffer } | null = null;
  saving: Promise<boolean> | null = null;
  loading: Promise<void> | null = null;
  timer: ReturnType<typeof setTimeout> | undefined;
  idle: ReturnType<typeof setTimeout> | undefined;
  epoch = 0;
  constructor(record: DocumentRecord) { this.record = record; }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  update(patch: Partial<Snapshot>) { this.snapshot = { ...this.snapshot, ...patch }; this.listeners.forEach(fn => fn()); status(); }
  adopt(record: DocumentRecord) { this.record = record; this.known.add(record.contentId); void queryClient.invalidateQueries({ queryKey: ["documents"] }); }
  async refresh(record: DocumentRecord): Promise<void> {
    if (this.known.has(record.contentId)) return;
    if (this.snapshot.pending) return;
    if (this.loading) { await this.loading; if (this.record.contentId !== record.contentId) return this.refresh(record); return; }
    this.record = record;
    this.update({ downloading: true });
    if (!record.available) return;
    const epoch = this.epoch;
    this.loading = (async () => {
      try {
        const content = await readDocumentContent({ id: record.id });
        if (epoch !== this.epoch || this.snapshot.pending) return;
        if (content.contentId !== record.contentId) return;
        this.known.add(content.contentId);
        this.update({ bytes: decodeWordBytes(content.base64), revision: this.snapshot.revision + 1, downloading: false, error: null });
      } catch (error) { if (epoch === this.epoch) this.update({ error: message(error) }); }
    })().finally(() => { this.loading = null; });
    await this.loading;
  }
  attach(serializer: Serializer) { this.serializer = serializer; }
  change() {
    assertWritable();
    if (suspended || this.snapshot.downloading) return;
    this.generation++;
    this.update({ pending: true });
    clearTimeout(this.timer); clearTimeout(this.idle);
    this.timer = setTimeout(() => { void this.flush(); }, 1500);
    this.idle = setTimeout(() => { void this.flush(true); }, 15000);
  }
  // Start serialization before React destroys the editor; the session owns the
  // resulting bytes and write even after its view has gone away.
  detach() {
    if (this.serializer && this.generation > this.savedGeneration) this.detachedCapture = { generation: this.generation, promise: this.serializer() };
    this.serializer = null;
    return this.flush(true);
  }
  flush(publish = false): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving.then(ok => ok ? this.flush(publish) : false);
    if (suspended) return Promise.resolve(!this.snapshot.pending);
    const epoch = this.epoch;
    const detached = this.detachedCapture;
    this.detachedCapture = null;
    const generation = detached?.generation ?? this.generation;
    const captured = detached?.promise ?? (generation > this.savedGeneration && this.serializer ? this.serializer() : null);
    this.saving = (async () => {
      try {
        if (captured) {
          const bytes = await captured;
          if (epoch !== this.epoch) return true;
          if (!bytes) throw new Error("Document serialization failed. Keep the document open and retry.");
          this.serialized = { generation, bytes };
        }
        if (epoch !== this.epoch) return true;
        if (this.serialized && this.serialized.generation > this.savedGeneration) {
          const local = this.serialized;
          let conflicted = false;
          try {
            this.adopt(await persist(() => saveDocumentContent({ id: this.record.id, bytesBase64: encode(local.bytes), expectedContentId: this.record.contentId })));
          } catch (error) {
            if (!message(error).includes(STALE_DOCUMENT_CONTENT)) throw error;
            const name = this.record.name.replace(/\.docx$/i, "");
            await persist(() => addDocumentBytes({ moduleId: this.record.moduleId, name: `${name} (conflicted copy).docx`, bytes: Array.from(new Uint8Array(local.bytes)) }));
            toast("Your edits were kept in a conflicted copy", { id: `word-conflict-${this.record.id}` });
            this.known.clear();
            conflicted = true;
          }
          this.savedGeneration = local.generation;
          this.unpublished = !conflicted;
          this.snapshot = { ...this.snapshot, bytes: new Uint8Array(local.bytes) };
          if (conflicted && this.generation === generation) {
            const remote = await readDocumentContent({ id: this.record.id });
            this.adopt({ ...this.record, contentId: remote.contentId });
            this.update({ bytes: decodeWordBytes(remote.base64), revision: this.snapshot.revision + 1 });
          }
        }
        if (publish && this.unpublished) { this.adopt(await persist(() => publishDocument({ id: this.record.id }))); this.unpublished = false; }
        if (this.generation > this.savedGeneration && !this.serializer && !this.detachedCapture) throw new Error("Pending document edits could not be serialized. Reopen the document and retry.");
        this.update({ pending: this.generation > this.savedGeneration, error: null });
        return true;
      } catch (error) { this.update({ error: message(error), pending: true }); return false; }
    })().finally(() => { this.saving = null; });
    return this.saving;
  }
  discard() { this.epoch++; clearTimeout(this.timer); clearTimeout(this.idle); this.serializer = null; this.detachedCapture = null; this.serialized = null; this.generation = this.savedGeneration = 0; this.unpublished = false; this.known.clear(); this.update({ bytes: null, pending: false, error: null, downloading: true }); }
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
