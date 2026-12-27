import { cardsChanged } from "../card-events";
import { refreshPdfAnnotations } from "@/lib/pdf-annotation-store";
import { appendSavedUpdate, contentKey, patchContent, type ContentUpdate, type FileType } from "@/lib/content";
import { dueCountsKey, isModuleOpen } from "@/lib/card-sync";
import { refreshDerived } from "@/lib/note-index";
import { modulesCache } from "@/lib/modules";
import { queryClient } from "@/lib/query-client";
import { forgetModule } from "@/lib/store";
import { saveQueue } from "@/lib/saves";
import { syncedFileArrived } from "./file-requests";
import { documentsKey } from "@/lib/use-documents";
import { refreshTodos } from "@/lib/todos";
import { refreshMarks } from "@/lib/worksheet-marks";
import { bankKey, refreshBankIndex } from "@/lib/question-bank";
// Dispatched on window with the module id when another device deleted it.
export const MODULE_DELETED_REMOTELY_EVENT = "memnoter:module-deleted-remotely";

export const MODULE_CONTENT_SYNCED_EVENT = "memnoter:module-content-synced";

const REINDEX_DELAY_MS = 2_000;

export type ApplyResult = {
  updates: { moduleId: string; update: ContentUpdate }[];
  modulesChanged: boolean;
  deleted: string[];
  reviewsChanged: boolean;
  filesChanged: boolean;
  annotationsChanged?: string[];
};

const reindexTimers = new Map<string, number>();
const reindexing = new Set<Promise<void>>();
const reindexWaiters = new Set<() => void>();

function resolveReindexWaiters() {
  if (reindexTimers.size || reindexing.size) return;
  for (const resolve of reindexWaiters) resolve();
  reindexWaiters.clear();
}

export function waitForRemoteReindex() {
  if (!reindexTimers.size && !reindexing.size) return Promise.resolve();
  return new Promise<void>(resolve => reindexWaiters.add(resolve));
}

export function scheduleReindex(moduleId: string) {
  window.clearTimeout(reindexTimers.get(moduleId));
  reindexTimers.set(
    moduleId,
    window.setTimeout(() => {
      const task = (async () => {
        reindexTimers.delete(moduleId);
        // An open note indexes itself as the editor shows the change.
        if (isModuleOpen(moduleId)) return;
        try {
          await refreshDerived(moduleId);
          void queryClient.invalidateQueries({ queryKey: dueCountsKey });
        } catch (error) {
          console.error(`Failed to index synced note ${moduleId}:`, error);
        }
      })();
      reindexing.add(task);
      void task.finally(() => {
        reindexing.delete(task);
        resolveReindexWaiters();
      });
    }, REINDEX_DELAY_MS),
  );
}

export function onRemote(result: ApplyResult) {
  applyRemoteChanges(result, true);
}

export function applyRemoteChanges(result: ApplyResult, reindex: boolean, publishCollections = true) {
  refreshPdfAnnotations(result.annotationsChanged ?? []);
  for (const { moduleId, update } of result.updates) {
    // The same path as a local save: an open editor applies the update from
    // the cache, and compaction then includes it.
    appendSavedUpdate(moduleId, update);
    // Closed notes may have no content cache entry to notify the mention index.
    void queryClient.invalidateQueries({ queryKey: ["mention-note", moduleId] });
    // Questions, worksheets and answers live in the module's content too.
    void queryClient.invalidateQueries({ queryKey: bankKey(moduleId) });
    void refreshBankIndex(moduleId);
    window.dispatchEvent(new CustomEvent(MODULE_CONTENT_SYNCED_EVENT, { detail: moduleId }));
    if (reindex) scheduleReindex(moduleId);
  }
  for (const moduleId of result.deleted) {
    saveQueue.drop(moduleId);
    forgetModule(moduleId);
    window.dispatchEvent(new CustomEvent(MODULE_DELETED_REMOTELY_EVENT, { detail: moduleId }));
    queryClient.removeQueries({ queryKey: contentKey(moduleId) });
  }
  if (publishCollections) {
    void invalidateRemoteCollections(result.modulesChanged || result.deleted.length > 0, result.reviewsChanged);
  }
}

export async function invalidateRemoteCollections(modulesChanged: boolean, reviewsChanged: boolean) {
  const modules = modulesChanged ? modulesCache.invalidate() : undefined;
  if (modulesChanged) void queryClient.invalidateQueries({ queryKey: ["sidebar-items"] });
  if (modulesChanged || reviewsChanged) {
    cardsChanged();
    // Card schedules are under the due counts' key too.
    void queryClient.invalidateQueries({ queryKey: dueCountsKey });
  }
  // Todo changes, worksheet marks and PDF metadata all arrive in the vault.
  void refreshTodos();
  void refreshMarks();
  void queryClient.invalidateQueries({ queryKey: documentsKey });
  await modules;
}

export function onFileStored(moduleId: string, file: FileType, reindex = true) {
  syncedFileArrived();
  void queryClient.invalidateQueries({ queryKey: documentsKey });
  if (!moduleId) return;
  patchContent(moduleId, content => !content.files.some(known => known.id === file.id)
    ? { ...content, files: [...content.files, file] } : content);
  // Image occlusion cards need their image to be indexed.
  if (reindex) scheduleReindex(moduleId);
}



// Desktop shutdown drains indexing before replacing its database generation.
export function cancelRemoteReindex() {
  for (const timer of reindexTimers.values()) window.clearTimeout(timer);
  reindexTimers.clear();
  resolveReindexWaiters();
}
export async function drainRemoteReindex() {
  cancelRemoteReindex();
  await Promise.allSettled([...reindexing]);
}
