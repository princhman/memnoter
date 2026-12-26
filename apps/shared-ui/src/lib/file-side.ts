// What sits beside a full-page file: a module's note or another file. The chat
// shares that side and keeps its own state.
import { createStore, useSelector } from "@tanstack/react-store";
import { hideChat } from "./agent/settings.ts";
import { windowViewStorage } from "./backend.ts";
import { IS_IOS, IS_IPAD } from "./platform.ts";
import { parsePdfPane } from "./pdf-state.ts";

export type FileSideView = "note" | "files";
export type FileSide = {
  open: boolean;
  view: FileSideView;
  width: number;
  /** The note last chosen; a file without a module starts without one. */
  noteModuleId?: string;
  /** The file last opened beside, or none while the list shows. */
  fileId?: string;
  /** Set once the panel has been used on this file. */
  used?: boolean;
};

/** Desktop only for now; iPad and iPhone keep their reader as it is. */
export const HAS_FILE_SIDE = !IS_IOS && !IS_IPAD;

const key = (documentId: string) => `file-side:${documentId}`;
const text = (value: unknown) => typeof value === "string" && value ? value : undefined;

function read(documentId: string): FileSide {
  let saved: Record<string, unknown> = {};
  try { saved = JSON.parse(windowViewStorage().getItem(key(documentId)) ?? "{}") ?? {}; } catch { /* Start closed. */ }
  return {
    open: saved.open === true,
    view: saved.view === "files" ? "files" : "note",
    width: parsePdfPane(saved).width,
    noteModuleId: text(saved.noteModuleId),
    fileId: text(saved.fileId),
    used: saved.used === true,
  };
}

const sides = new Map<string, ReturnType<typeof createStore<FileSide>>>();

function sideStore(documentId: string) {
  let store = sides.get(documentId);
  if (!store) { store = createStore(read(documentId)); sides.set(documentId, store); }
  return store;
}

export const readFileSide = (documentId: string) => sideStore(documentId).state;

export function updateFileSide(documentId: string, patch: Partial<FileSide>) {
  const store = sideStore(documentId);
  // Asking for the note or a file switches the side away from the chat.
  if (patch.open) hideChat();
  store.setState(state => ({ ...state, ...patch, used: true }));
  try { windowViewStorage().setItem(key(documentId), JSON.stringify(store.state)); } catch { /* Lasts until restart. */ }
}

export const useFileSide = (documentId: string) => useSelector(sideStore(documentId), state => state);
