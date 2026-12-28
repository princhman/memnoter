import { fromBase64 } from "./base64";
import { isNoteFromNewerVersion } from "./editor-schema";
import { queryClient } from "./query-client.ts";
import { call as invoke, isTauri } from "./backend.ts";
import { hasWebShell } from "./web-shell";
import * as Y from "yjs";
import { drawingReference } from "./drawing";

type NoteBytes = number[] | Uint8Array;

export type ContentUpdate = {
  id: number;
  bytes: NoteBytes;
};

export type FileType = {
  id: string;
  path: string;
  file_type: string;
};

export type GetContentResponse = {
  state: NoteBytes;
  updates: ContentUpdate[];
  files: FileType[];
};

// Only collect on the first load of a note in this app session. Later loads
// may overlap pending pastes/saves or an editor with live undo/redo history.
const loadedModules = new Set<string>();

// Byte arrays each doc has already integrated. Reconciled query data reuses
// the arrays it was read with, and re-applying a Yjs update is a no-op that
// still decodes it in full (twice per large note open, before this).
const appliedBytes = new WeakMap<Y.Doc, WeakSet<NoteBytes>>();
export const appliedContentUpdateId = new WeakMap<Y.Doc, number>();

export function applySavedContent(doc: Y.Doc, content: GetContentResponse) {
  let applied = appliedBytes.get(doc);
  if (!applied) appliedBytes.set(doc, applied = new WeakSet());
  const seen = applied;
  // Notify the editor once with the finished document, not after every edit
  // in the persisted history. Loading must not enter autosave or undo history.
  doc.transact(() => {
    if (content.state.length > 0 && !seen.has(content.state)) {
      Y.applyUpdate(doc, asBytes(content.state));
      seen.add(content.state);
    }
    for (const update of content.updates) {
      if (seen.has(update.bytes)) continue;
      Y.applyUpdate(doc, asBytes(update.bytes));
      seen.add(update.bytes);
      appliedContentUpdateId.set(doc, Math.max(appliedContentUpdateId.get(doc) ?? 0, update.id));
    }
  }, LOAD_ORIGIN);
}

// The wire format is optional so older cores can still serve an editor.
function asBytes(bytes: NoteBytes) {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

type EncodedContent = {
  state: string;
  updates: { id: number; bytes: string }[];
  files: FileType[];
};

function isEncodedContent(data: GetContentResponse | EncodedContent): data is EncodedContent {
  return typeof data.state === "string";
}

export async function readNoteContent(moduleId: string): Promise<GetContentResponse> {
  const data = await invoke<GetContentResponse | EncodedContent>("get_content", { moduleId, base64: true });
  if (!isEncodedContent(data)) return data;
  return {
    state: fromBase64(data.state),
    updates: data.updates.map(({ id, bytes }) => ({ id, bytes: fromBase64(bytes) })),
    files: data.files,
  };
}

// Reading ahead must never delete files or retain a live editor. Only
// perform cleanup when the user actually opens the note.
export function noteContentQuery(moduleId: string) {
  return {
    ...contentQueryOptions(moduleId),
    queryFn: () => readNoteContent(moduleId),
    staleTime: Infinity,
  };
}

// A press can be cancelled or followed by a different press. Hold only one
// decoded snapshot, never an editor, and hand it to at most one mount.
let intent: {
  moduleId: string;
  timer?: ReturnType<typeof setTimeout>;
  snapshot?: { data: GetContentResponse; doc: Y.Doc };
} | undefined;

export async function prepareNoteContent(moduleId: string) {
  // Reuse a hover read on press. A sync or local write in between must
  // still get a fresh document, even if the module ID did not change.
  if (intent?.moduleId === moduleId) {
    const cached = queryClient.getQueryState<GetContentResponse>(contentKey(moduleId));
    if (!intent.snapshot || (cached && !cached.isInvalidated && cached.data === intent.snapshot.data)) return;
  }
  const request = { moduleId };
  clearTimeout(intent?.timer);
  intent = request;
  intent.timer = setTimeout(() => { if (intent === request) intent = undefined; }, 1_000);
  try {
    await queryClient.fetchQuery({ ...noteContentQuery(moduleId), retry: false, gcTime: 10_000 });
    if (intent !== request) return;
    // Query publication merges saved receipts, unlike the raw IPC result.
    const data = queryClient.getQueryData<GetContentResponse>(contentKey(moduleId));
    if (!data || (!data.state.length && !data.updates.length)) return;
    const doc = new Y.Doc();
    applySavedContent(doc, data);
    intent.snapshot = { data, doc };
  } catch {
    // A speculative failure belongs to the normal opening path.
    if (intent === request) intent = undefined;
  }
}

export function openNoteDocument(moduleId: string, pending: boolean) {
  const prepared = intent?.moduleId === moduleId ? intent : undefined;
  if (prepared) { clearTimeout(prepared.timer); intent = undefined; }
  const snapshot = prepared?.snapshot;
  const cached = queryClient.getQueryState<GetContentResponse>(contentKey(moduleId));
  const ready = snapshot && !pending && !cached?.isInvalidated && snapshot.data === cached?.data;
  const doc = ready ? snapshot.doc : new Y.Doc();
  let loaded = !!ready;
  const changes: number[][] = [];
  const keep = (update: Uint8Array, origin: unknown) => {
    if (origin === LOAD_ORIGIN) loaded = true;
    else if (loaded) changes.push(Array.from(update));
  };
  // A prefilled editor can repair card IDs during construction, before
  // React runs any effects. Never publish repairs until it has committed.
  doc.on("update", keep);
  return { doc, changes, keep };
}

export async function cleanupOpenedNote(moduleId: string, content: GetContentResponse, doc: Y.Doc) {
  if (loadedModules.has(moduleId)) return;
  loadedModules.add(moduleId);
  if (!content.files.length) return;
  try {
    // Incomplete update chains cannot prove that a file is unused.
    if (doc.store.pendingStructs || doc.store.pendingDs) return;

    // Future content may reference files through fields this build cannot see.
    if (isNoteFromNewerVersion(doc)) return;

    const referenced = new Set<string>();
    for (const node of doc.getXmlFragment("default").createTreeWalker(() => true)) {
      if (node instanceof Y.XmlElement) {
        const fileId = node.getAttribute("fileId");
        if (typeof fileId === "string") referenced.add(fileId);
        const drawing = drawingReference(node.getAttribute("drawing"));
        if (drawing?.sourceId) referenced.add(drawing.sourceId);
        if (drawing?.previewId) referenced.add(drawing.previewId);
      }
    }
    const fileIds = content.files
      .filter((file) => file.file_type !== "application/pdf" && !referenced.has(file.id))
      .map((file) => file.id);
    if (fileIds.length === 0) return;

    // Submit the original snapshot and watermark before allowing edits.
    // The core rechecks both plus live asset references under its DB lock.
    const ids = await invoke<string[]>("cleanup_files", {
      moduleId,
      fileIds,
      expectedState: Array.isArray(content.state) ? content.state : Array.from(content.state),
      expectedUpdateId: content.updates.reduce((latest, update) => Math.max(latest, update.id), 0),
    });
    if (!ids.length) return;
    const deleted = new Set(ids);
    // A save or paste may have updated the cache during the reference scan.
    patchContent(moduleId, current => ({
      ...current, files: current.files.filter(file => !deleted.has(file.id)),
    }));
  } catch (error) {
    console.error("Failed to clean up unused images:", error);
  }
}

// Receipts outlive reads and cache eviction. A query may publish a disk snapshot
// taken before add_update completed, even after onSaved patched the cache.
const checkpoints = new Map<string, Uint8Array>();
// Cached patches preserve the state reference. Merge only an older snapshot,
// never re-encode the whole note for each keystroke after compaction.
const includedCheckpoint = new WeakMap<NoteBytes, Uint8Array>();
const acknowledgements = new Map<string, Map<number, ContentUpdate>>();
export function acknowledgeContent(moduleId: string, update: ContentUpdate) {
  let receipts = acknowledgements.get(moduleId);
  if (!receipts) acknowledgements.set(moduleId, receipts = new Map());
  receipts.set(update.id, update);
}
export function acknowledgeCompaction(moduleId: string, state: NoteBytes, represented: ContentUpdate[]) {
  checkpoints.set(moduleId, asBytes(state));
  const receipts = acknowledgements.get(moduleId);
  for (const update of represented) {
    if (receipts?.get(update.id) === update) receipts.delete(update.id);
  }
}
export function reconcileContent(moduleId: string, content: GetContentResponse): GetContentResponse {
  const updates = new Map(content.updates.map(update => [update.id, update]));
  for (const update of acknowledgements.get(moduleId)?.values() ?? []) updates.set(update.id, update);
  const checkpoint = checkpoints.get(moduleId);
  let state = content.state;
  if (checkpoint && state !== checkpoint && includedCheckpoint.get(state) !== checkpoint) {
    state = state.length ? Y.mergeUpdates([asBytes(state), checkpoint]) : checkpoint;
    includedCheckpoint.set(state, checkpoint);
  }
  return { ...content, state, updates: [...updates.values()].sort((a, b) => a.id - b.id) };
}
export function contentQueryOptions(moduleId: string) {
  return {
    queryKey: contentKey(moduleId),
    // Runs at QueryClient publication, including after an outstanding read.
    structuralSharing: (_old: unknown, incoming: unknown) => reconcileContent(moduleId, incoming as GetContentResponse),
  };
}

export const LOAD_ORIGIN = "tauri-load";
export const contentKey = (moduleId: string) => ["content", moduleId] as const;

export const sidebarSectionsKey = (moduleId: string) => [...contentKey(moduleId), "sidebar-sections"] as const;

export function patchContent(moduleId: string, patch: (content: GetContentResponse) => GetContentResponse) {
  queryClient.setQueryData<GetContentResponse>(contentKey(moduleId), content => content && patch(content));
}

export function appendSavedUpdate(moduleId: string, update: ContentUpdate) {
  acknowledgeContent(moduleId, update);
  patchContent(moduleId, content => ({ ...content, updates: [...content.updates.filter(known => known.id !== update.id), update] }));
  void queryClient.invalidateQueries({ queryKey: sidebarSectionsKey(moduleId) });
}

export function desktopNoteSnapshot(doc: Y.Doc) {
  return isTauri() || hasWebShell() ? Array.from(Y.encodeSnapshot(Y.snapshot(doc))) : undefined;
}
