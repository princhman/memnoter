import { createStore, useSelector } from "@tanstack/react-store";
import { windowViewStorage } from "./backend";
import { hideChat } from "./agent/settings";
import { parsePdfPane, type PdfPaneState } from "./pdf-state";
function readPane(moduleId: string): PdfPaneState {
  try { return parsePdfPane(JSON.parse(windowViewStorage().getItem(`pdf-pane:${moduleId}`) ?? "null")); }
  catch { return parsePdfPane(null); }
}
const panes = new Map<string, ReturnType<typeof createStore<PdfPaneState>>>();
function paneStore(moduleId: string) {
  let store = panes.get(moduleId);
  if (!store) { store = createStore(readPane(moduleId)); panes.set(moduleId, store); }
  return store;
}
export function updatePdfPane(moduleId: string, patch: Partial<PdfPaneState>) {
  const store = paneStore(moduleId);
  // Asking for a file switches the side panel to Files.
  if (patch.open) hideChat();
  store.setState(state => ({ ...state, ...patch }));
  try { windowViewStorage().setItem(`pdf-pane:${moduleId}`, JSON.stringify(store.state)); } catch { /* Storage may be unavailable. */ }
}
export const pdfPageRequest = createStore<{ id: string; page: number; serial: number; paneModuleId?: string } | null>(null);
export function requestPdfPage(id: string, page: number, paneModuleId?: string) {
  pdfPageRequest.setState(old => ({ id, page, paneModuleId, serial: (old?.serial ?? 0) + 1 }));
}
export function openPdfPane(moduleId: string, active: string) { updatePdfPane(moduleId, { open: true, active }); }
export function readOpenWorksheet(moduleId: string) {
  try { return windowViewStorage().getItem(`worksheet-open:${moduleId}`); }
  catch { return null; }
}
// Where the reader was in a module's open worksheet, until it closes.
type WorksheetView = { attemptId: string; index: number; folded: Set<string>; scroll: Map<number, number> };
const worksheetViews = new Map<string, WorksheetView>();
export function worksheetView(moduleId: string, attemptId: string) {
  let view = worksheetViews.get(moduleId);
  if (view?.attemptId !== attemptId) {
    view = { attemptId, index: 0, folded: new Set(), scroll: new Map() };
    worksheetViews.set(moduleId, view);
  }
  return view;
}
export function rememberWorksheet(moduleId: string, id: string | null) {
  if (!id) worksheetViews.delete(moduleId);
  try {
    const storage = windowViewStorage();
    const key = `worksheet-open:${moduleId}`;
    if (id) storage.setItem(key, id);
    else storage.removeItem(key);
  } catch { /* Storage may be unavailable; the worksheet just won't reopen. */ }
}
export const worksheetPdfRequest = createStore<{ moduleId: string; attemptId: string; documentId: string } | null>(null);

// Track open attempts independently of whether their surface is visible. Two
// question banks of one module can be mounted at once (a page leaving while the
// next arrives), so each registers on its own and removes only itself.
const worksheetModules = createStore<readonly { moduleId: string; close: () => void }[]>([]);
export function setWorksheetOpen(moduleId: string, close: () => void) {
  const entry = { moduleId, close };
  worksheetModules.setState(list => [...list, entry]);
  return () => worksheetModules.setState(list => list.filter(other => other !== entry));
}
/** Closes the module's open worksheet in every bank showing it, or every open worksheet. */
export function closeOpenWorksheet(moduleId?: string) {
  const target = moduleId ?? worksheetModules.state[0]?.moduleId;
  for (const entry of worksheetModules.state.filter(entry => entry.moduleId === target)) entry.close();
}
export function useAnyWorksheetOpen() { return useSelector(worksheetModules, list => list[0]?.moduleId ?? null); }
// Root header slots a desktop worksheet portals its back/title and controls into.
export const WORKSHEET_CRUMB_SLOT = "worksheet-crumb-slot";
// The breadcrumb can be redrawn while a worksheet stays open, so the worksheet follows the live slot.
export const worksheetCrumbSlot = createStore<HTMLElement | null>(null);
export const setWorksheetCrumbSlot = (element: HTMLElement | null) => {
  if (element || worksheetCrumbSlot.state) worksheetCrumbSlot.setState(() => element);
};
export const WORKSHEET_ACTIONS_SLOT = "worksheet-actions-slot";
export function useWorksheetOpen(moduleId: string) { return useSelector(worksheetModules, list => list.some(entry => entry.moduleId === moduleId)); }
export function usePdfPane(moduleId: string, { worksheetSurfaceVisible = true } = {}) {
  const pane = useSelector(paneStore(moduleId), state => state);
  const worksheet = useWorksheetOpen(moduleId);
  return worksheetSurfaceVisible && worksheet && pane.open ? { ...pane, open: false } : pane;
}
