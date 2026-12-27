// The one side panel. The page on screen says what it can show there, and the
// chat, where it is on, is one more tab.
import { createContext, useId, useLayoutEffect } from "react";
import { createStore, useSelector } from "@tanstack/react-store";
import { agentPanel, agentSettings, chatShowing, hideChat, setAgentPanel } from "./agent/settings.ts";
import { windowViewStorage } from "./backend.ts";

export type PageTab = "note" | "files" | "preview";
export type SideTab = PageTab | "chat";
export type PageSide = {
  /** Names the page, to remember its last tab. */
  page: string;
  tabs: readonly PageTab[];
  view: PageTab;
  open: boolean;
  width: number;
  show: (view: PageTab) => void;
  close: () => void;
  setWidth: (width: number) => void;
};

const sides = createStore<Record<string, PageSide>>({});
const current = (): PageSide | undefined => Object.values(sides.state)[0];

/** The page's own part of the panel, or null while it has none. */
export function useRegisterSide(side: PageSide | null) {
  const id = useId();
  useLayoutEffect(() => {
    if (!side) return;
    sides.setState(old => ({ ...old, [id]: side }));
    return () => sides.setState(({ [id]: _, ...rest }) => rest);
  }, [id, side?.page, side?.view, side?.open, side?.width, side?.show, side?.close, side?.setWidth]);
}

export const usePageSide = () => useSelector(sides, state => Object.values(state)[0] as PageSide | undefined);

const tabKey = (page: string) => `side-tab:${page}`;
const rememberedChat = (page: string) => {
  try { return windowViewStorage().getItem(tabKey(page)) === "chat"; } catch { return false; }
};

export const showingTab = (): SideTab | undefined => chatShowing() ? "chat" : current()?.open ? current()!.view : undefined;

export function openTab(tab: SideTab) {
  if (tab === "chat") setAgentPanel({ open: true });
  else current()?.show(tab);
}

/** Closing only hides it: a running reply and a waiting approval carry on. */
export function closePanel() {
  const side = current(), tab = showingTab();
  if (side && tab) try { windowViewStorage().setItem(tabKey(side.page), tab); } catch { /* Opens on its own tab. */ }
  hideChat();
  if (side?.open) side.close();
}

export const toggleTab = (tab: SideTab) => showingTab() === tab ? closePanel() : openTab(tab);

/** Reopens on the tab last used on this page. */
export function togglePanel() {
  if (showingTab()) return closePanel();
  const side = current();
  const chat = agentSettings.state.enabled && (!side || rememberedChat(side.page));
  openTab(chat ? "chat" : side?.view ?? "chat");
}

/** The width follows the page's pane, so switching tabs never resizes. */
export function setPanelWidth(width: number) {
  const side = current();
  if (side) side.setWidth(width);
  else setAgentPanel({ width });
}

export function usePanelWidth() {
  const own = useSelector(agentPanel, state => state.width);
  return usePageSide()?.width ?? own;
}

// The page's floating outline sits at the window's edge and must clear the panel.
export function clearOutline(pane: HTMLElement | null) {
  if (!pane) return;
  const root = document.documentElement;
  const observer = new ResizeObserver(() => {
    if (getComputedStyle(pane).visibility === "hidden") root.style.removeProperty("--agent-pane-width");
    else root.style.setProperty("--agent-pane-width", `${pane.getBoundingClientRect().width + 4}px`);
  });
  observer.observe(pane);
  return () => { observer.disconnect(); root.style.removeProperty("--agent-pane-width"); };
}

// While a panel is docked beside the page, the header stops at its edge and the
// panel's top row moves up into the header above it, so the panel runs to the top.
const dockedPanels = createStore<Record<string, number>>({});
export function setDockedPanel(id: string, width: number | null) {
  dockedPanels.setState(({ [id]: old, ...rest }) => width === null ? (old === undefined ? dockedPanels.state : rest) : old === width ? dockedPanels.state : { ...rest, [id]: width });
}
/** The width the docked panel takes from the right of the window, divider included; 0 with none. */
export const useDockedPanelWidth = () => useSelector(dockedPanels, state => Math.max(0, ...Object.values(state)));
export const sidePanelHeaderSlot = createStore<HTMLElement | null>(null);
export const setSidePanelHeaderSlot = (element: HTMLElement | null) => {
  if (element || sidePanelHeaderSlot.state) sidePanelHeaderSlot.setState(() => element);
};
/** Whether the pane around is docked and shown, so its top row belongs in the header. */
export const DockedPaneContext = createContext(false);
