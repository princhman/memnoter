import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { noteSaveCheckpoint } from "@/lib/saves";
import { desktopNoteSnapshot, LOAD_ORIGIN } from "./content";
import type { Doc, Transaction } from "yjs";
import { isSchemaReadOnly } from "./guarded-collaboration";
import { settled } from "@/lib/async-work";
import { writeCards } from "@/lib/card-writes";
import { isWriteAdmitted, registerFlusher, type WritePermit } from "@/lib/write-lifecycle";
import { createEditorWriteSync } from "@/lib/editor-write-sync";
import { startOfDay, endOfDay, subscribeDay } from "@/lib/day-clock";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/react";
import { call as invoke } from "./backend.ts";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { blockIdOf } from "@/lib/cards";
import { readCardSnapshot } from "./card-snapshot";
import type { CardSchedule, EditCards } from "@/lib/flashcards";

import { dueCountsKey } from "./card-events";
import { studyDay } from "./card-state";
import type { Activity } from "./home-activity";
import { isStaleNote } from "./stale-note";
import { appStore } from "./store.ts";
import { useSelector } from "@tanstack/react-store";

const SYNC_DEBOUNCE_MS = 800;
const DUE_REFRESH_MS = 60_000;

const editorSync = createEditorWriteSync(SYNC_DEBOUNCE_MS);
export const flushCardSyncs = editorSync.flush;

const refreshStoredNote = async (moduleId: string, permit?: WritePermit) =>
  (await import("@/lib/note-index")).refreshDerived(moduleId, permit);
registerFlusher("cards", flushCardSyncs);

export { dueCountsKey };
const currentDay = () => startOfDay(Date.now());
const noDay = () => null;
const subscribeNoDay = () => () => {};

export function createdAtCutoff() {
  return appStore.state.skipCardsCreatedToday ? currentDay() : null;
}

export function useCreatedAtCutoff() {
  const enabled = useSelector(appStore, (state) => state.skipCardsCreatedToday);
  return useSyncExternalStore(enabled ? subscribeDay : subscribeNoDay, enabled ? currentDay : noDay);
}

// Notes open in an editor, which keeps their cards in sync itself.
const openModules = new Map<string, number>();
const cardWriteQueues = new Map<string, Promise<void>>();

// Keeps a module's cards in the database in step with an editor's text: now,
// after edits settle, and when stopped. `flush` waits until the database has
// the editor's current cards, including ids renewed after a conflict.
// In the background (no editor on screen) a stale write is the caller's to
// retry: refreshing from here would wait on the refresh that started it.
export function startCardSync(editor: Editor, moduleId: string, onSynced: () => void, admittedPermit?: WritePermit, background = false) {
  let lastSent: ReturnType<typeof snapshot> | undefined;
  let lastWrite = Promise.resolve();

  const doc: Doc | undefined = ySyncPluginKey.getState(editor.state)?.doc;
  const snapshot = () => {
    const document = editor.state.doc;
    const checkpoint = doc ? noteSaveCheckpoint(doc, moduleId) : undefined;
    const noteSnapshot = doc ? desktopNoteSnapshot(doc) : undefined;
    return { document, checkpoint, noteSnapshot };
  };

  const wasSent = (current: ReturnType<typeof snapshot>) => lastSent?.document === current.document &&
    lastSent.checkpoint?.edit === current.checkpoint?.edit &&
    lastSent.checkpoint?.appliedId === current.checkpoint?.appliedId &&
    lastSent.noteSnapshot?.join(",") === current.noteSnapshot?.join(",");

  const sync = (permit: WritePermit | undefined = admittedPermit, captured?: ReturnType<typeof snapshot>): Promise<void> => {
    debounce.cancel();
    if (!isWriteAdmitted(permit) || isSchemaReadOnly(editor)) return Promise.resolve();
    const current = captured ?? snapshot();
    if (wasSent(current)) return lastWrite;
    lastSent = current;
    const { document, checkpoint, noteSnapshot } = current;
    // Include close/reopen in the ordering: a background scan from the old
    // editor may still be running when the next editor opens.
    const queuedWrite = (cardWriteQueues.get(moduleId) ?? Promise.resolve())
      .then(async () => {
        const updateId = await checkpoint?.updateId().catch(error => {
          // A caller waiting to navigate or quit still sees the save error.
          // Resume indexing once the queue actually saves this edit.
          if (lastSent === current) {
            lastSent = undefined;
            void checkpoint.whenSaved().then(saved => {
              if (!saved || lastSent || (editor.isDestroyed && isModuleOpen(moduleId))) return;
              void settled(sync(permit, editor.isDestroyed ? current : undefined));
            });
          }
          throw error;
        });
        if (isSchemaReadOnly(editor)) return [];
        const cards = await readCardSnapshot(document);
        if (isSchemaReadOnly(editor)) return [];
        return writeCards<string[]>("sync_cards", { moduleId, cards, updateId, noteSnapshot }, permit);
      })
      .then((conflicts) => {
        // Blocks copied from another note get their own cards here.
        if (conflicts.length > 0 && !editor.isDestroyed && !isSchemaReadOnly(editor)) {
          editor.commands.renewCardIds(conflicts.map(blockIdOf));
        }
        onSynced();
      });
    const queued = settled(queuedWrite);
    cardWriteQueues.set(moduleId, queued);
    void queued.then(() => {
      if (cardWriteQueues.get(moduleId) === queued) cardWriteQueues.delete(moduleId);
    });

    // A refresh can start its own card sync. Release the module queue first.
    const write = queuedWrite
      .catch(async (error: unknown) => {
        if (background || !isStaleNote(error)) throw error;
        await refreshStoredNote(moduleId, permit);
        onSynced();
      })
      .catch((error) => {
        if (lastSent === current) lastSent = undefined;
        console.error("Failed to sync flashcards:", error);
        throw error;
      });
    lastWrite = write;
    editorSync.track(write);
    return write;
  };

  const flush = async (permit?: WritePermit) => {
    do { await sync(permit); }
    while (isWriteAdmitted(permit) && !editor.isDestroyed && !isSchemaReadOnly(editor) && !wasSent(snapshot()));
  };
  const debounce = editorSync.attach(flush);
  const schedule = debounce.schedule;
  void settled(sync());
  editor.on("update", schedule);
  const onSavedContent = (transaction: Transaction) => {
    if (transaction.origin === LOAD_ORIGIN && transaction.changed.size > 0) schedule();
  };
  doc?.on("afterTransaction", onSavedContent);

  const stop = () => {
    editor.off("update", schedule);
    doc?.off("afterTransaction", onSavedContent);
    debounce.stop();
  };
  return { flush, stop };
}

// Syncs once the note has loaded (cards written before ids existed get them
// then), after edits settle, and when the note closes.
export function useCardSync(editor: Editor | null, moduleId: string, ready: boolean) {
  const queryClient = useQueryClient();
  // Before loading starts, so a background check never races this editor.
  useLayoutEffect(() => {
    openModules.set(moduleId, (openModules.get(moduleId) ?? 0) + 1);
    return () => {
      const count = openModules.get(moduleId)! - 1;
      if (count === 0) openModules.delete(moduleId);
      else openModules.set(moduleId, count);
    };
  }, [moduleId]);

  useEffect(() => {
    if (!editor || !ready) return;
    return startCardSync(editor, moduleId, () => {
      void queryClient.invalidateQueries({ queryKey: dueCountsKey });
    }).stop;
  }, [editor, moduleId, ready, queryClient]);
}

export function isModuleOpen(moduleId: string) {
  return openModules.has(moduleId);
}

// Keep the cached query outside the hook's closure so it cannot retain the editor.
function scheduleReader(moduleId: string) {
  return () => invoke<CardSchedule[]>("card_schedules", { moduleId });
}

// When the module's cards are due and were last reviewed, shown beside each
// card in the editor. Under the due counts' key, so every change that
// refreshes the counts (syncs, grades, deletions) refreshes these too.
export function useCardSchedules(editor: Editor | null, moduleId: string, ready: boolean, edit?: EditCards) {
  const cutoff = useCreatedAtCutoff();
  const { data, dataUpdatedAt } = useQuery({
    queryKey: [...dueCountsKey, "schedules", moduleId],
    queryFn: scheduleReader(moduleId),
    enabled: ready,
    // Cards fall due as time passes.
    refetchInterval: DUE_REFRESH_MS,
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed || !data) return;
    // As of the fetch, which repeats every minute.
    editor.commands.setCardSchedules(data.map((card) =>
      cutoff !== null && card.state === 0 && card.lastReviewAt === null && card.createdAt >= cutoff
        ? { ...card, dueAt: Math.max(card.dueAt, endOfDay(Date.now())) } : card), dataUpdatedAt, edit);
  }, [editor, data, dataUpdatedAt, cutoff, edit]);
}

// Cards due now, split like Anki: never reviewed, in (re)learning steps, and
// graduated cards due again. Unlike Anki, a card due later today is not due
// yet; those are counted apart, split the same way.
type Split = { new: number; learning: number; review: number };
export type CardCounts = Split & { laterToday?: Split };

const none = (): Required<CardCounts> => ({
  new: 0, learning: 0, review: 0, laterToday: { new: 0, learning: 0, review: 0 },
});

export type DailyLimit = { new: number; review: number };
type DueCountRow = Split & {
  moduleId: string; count: number; laterNew: number; laterLearning: number; laterReview: number;
  dailyLimit?: DailyLimit;
};
const splitCount = (row: DueCountRow): Required<CardCounts> => ({
  new: row.new,
  learning: row.learning,
  review: row.review,
  laterToday: { new: row.laterNew, learning: row.laterLearning, review: row.laterReview },
});

export const reviewActivityQuery = queryOptions({
  queryKey: [...dueCountsKey, "review-activity"],
  queryFn: () => invoke<Activity[]>("home_activity"),
  staleTime: DUE_REFRESH_MS,
  refetchInterval: DUE_REFRESH_MS,
});

export function dueCountsQuery(cutoff: number | null) {
  return queryOptions({
    queryKey: [...dueCountsKey, cutoff],
    placeholderData: previous => previous,
    queryFn: async () => {
      const now = Date.now();
      const [rows, day] = await Promise.all([
        invoke<(DueCountRow & { all?: DueCountRow })[]>("due_counts", { now, dayEnd: endOfDay(now), createdAtCutoff: cutoff }),
        studyDay(now).catch(() => undefined),
      ]);
      return { rows, end: day?.end ?? endOfDay(now), studyDate: day?.label };
    },
    refetchInterval: query => {
      const end = query.state.data?.end;
      return end ? Math.min(DUE_REFRESH_MS, Math.max(50, end - Date.now() + 50)) : DUE_REFRESH_MS;
    },
  });
}

export function useDueCounts(enabled = true) {
  const cutoff = useCreatedAtCutoff();
  const { data, isPending, isError, refetch } = useQuery({ ...dueCountsQuery(cutoff), enabled });
  const rows = data?.rows ?? [];
  const byModule = new Map(rows.map(row => [row.moduleId, row]));
  const total = none();
  const limited = { new: 0, review: 0 };
  for (const row of rows) {
    const scoped = row.all ?? row;
    const counts = splitCount(scoped);
    for (const key of ["new", "learning", "review"] as const) {
      total[key] += counts[key];
      total.laterToday[key] += counts.laterToday[key];
    }
    limited.new += scoped.dailyLimit?.new ?? 0;
    limited.review += scoped.dailyLimit?.review ?? 0;
  }
  return {
    total,
    isPending,
    isError,
    refetch,
    studyDate: data?.studyDate,
    forModule: (moduleId: string) => {
      const row = byModule.get(moduleId);
      return row ? splitCount(row) : none();
    },
    limitFor: (moduleId?: string) => moduleId ? byModule.get(moduleId)?.dailyLimit : limited,
  };
}
