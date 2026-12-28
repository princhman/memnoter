import { invoke } from "@tauri-apps/api/core";
import { call, isTauri, listen } from "./backend";
import { refreshDerived } from "./note-index";
import { exportWebCards, hasWebShell } from "./web-shell";
import { flushAll } from "./write-lifecycle";

const EXPORT_CARDS_EVENT = "memnoter:export-cards";
export const exportCardsLabel = "Export cards…";

export type CardExportRequest = {
  moduleId?: string;
  selected?: string[];
  onClose?: () => void;
};

export type CardExportScope = { type: "all" } | { type: "module"; id: string } | { type: "selection"; ids: string[] };
export type CardExportOptions = {
  scope: CardExportScope;
  format: "anki" | "csv";
  includeScheduling: boolean;
};
export type CardExportProgress = { phase: "cards" | "media"; written: number; total: number };
export type CardExportReport = {
  cards: number;
  missingMedia: number;
  simplifiedCards: number;
  mergedTags: number;
  changedTags: number;
  changedIdentities: number;
  changedNoteTypes: number;
  newCardsWithDroppedDueDates: number;
};

export function requestCardExport(request: CardExportRequest = {}) {
  if (isTauri() || hasWebShell()) window.dispatchEvent(new CustomEvent(EXPORT_CARDS_EVENT, { detail: request }));
}

export function onCardExportRequest(handler: (request: CardExportRequest) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<CardExportRequest>).detail);
  window.addEventListener(EXPORT_CARDS_EVENT, listener);
  return () => window.removeEventListener(EXPORT_CARDS_EVENT, listener);
}

export async function saveCardExport(
  options: CardExportOptions, signal: AbortSignal, progress: (progress: CardExportProgress) => void,
): Promise<CardExportReport | null> {
  await flushAll();
  if (signal.aborted) return null;
  if (options.scope.type !== "selection") {
    const notes = await call<{ id: string }[]>("unindexed_card_modules");
    const moduleId = options.scope.type === "module" ? options.scope.id : undefined;
    for (const { id } of notes) {
      if (signal.aborted) return null;
      if (!moduleId || id === moduleId) await refreshDerived(id);
    }
  }
  if (signal.aborted) return null;
  if (hasWebShell()) return exportWebCards(options, signal);
  const id = crypto.randomUUID();
  const unlisten = await listen<CardExportProgress>("card-export-progress", ({ payload }) => progress(payload));
  const cancel = () => {
    void invoke("cancel_card_export", { id }).catch(error => console.error("Could not cancel the card export", error));
  };
  try {
    if (signal.aborted) return null;
    signal.addEventListener("abort", cancel, { once: true });
    return await invoke<CardExportReport | null>("export_cards", { id, options });
  } finally {
    signal.removeEventListener("abort", cancel);
    unlisten();
  }
}
