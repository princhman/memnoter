import { useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useSelector } from "@tanstack/react-store";
import { Eye, Files, MessageSquare, NotebookText, PanelRight, X } from "lucide-react";
import { agentPanel, agentSettings, useChatShowing } from "@/lib/agent/settings";
import { isTauri } from "@/lib/backend";
import { closePanel, DockedPaneContext, openTab, sidePanelHeaderSlot, togglePanel, usePageSide, type SideTab } from "@/lib/side-panel";
import { action, formatKeys } from "@/lib/shortcuts";
import { Tabs, TabsList, TabsTab } from "./ui/tabs";
import { ToolButton } from "./ui/tool-button";

const NAMES: Record<SideTab, string> = { note: "Note", files: "Files", preview: "Preview", chat: "Chat" };
// The same icons as the sidebar's Files and a note's chips.
const ICONS = { note: NotebookText, files: Files, preview: Eye, chat: MessageSquare };
const ACTIVITY = { running: "replying", waiting: "waiting for approval" };

export const useChatEnabled = () => useSelector(agentSettings, state => state.enabled) && isTauri();

/** What the panel offers on this page. */
function usePanel() {
  const side = usePageSide();
  const enabled = useChatEnabled();
  const chat = useChatShowing();
  const activity = useSelector(agentPanel, state => state.activity);
  const tabs: SideTab[] = [...side?.tabs ?? [], ...enabled ? ["chat" as const] : []];
  const value: SideTab | undefined = chat && enabled ? "chat" : side?.open ? side.view : undefined;
  return { tabs, value, side, activity: enabled ? activity : undefined };
}

// Narrower than this, with tabs to keep in place, the panel lies over the page.
const NARROW = "(max-width: 1000px)";

export function useOverlayPanel() {
  const enabled = useChatEnabled();
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return enabled && narrow;
}

const dot = (activity: keyof typeof ACTIVITY, className: string) =>
  <span aria-hidden="true" className={`absolute size-2 rounded-full bg-primary ${className} ${activity === "running" ? "animate-pulse motion-reduce:animate-none" : ""}`} />;

// The panes are separate boxes, so focus follows the tab into the one now shown.
function focusSelectedTab() {
  requestAnimationFrame(() => {
    for (const tab of document.querySelectorAll<HTMLElement>("[data-side-tabs] [aria-selected=true]")) {
      tab.focus();
      if (document.activeElement === tab) return;
    }
  });
}

/** With tabs, the panel's row already names what is below it. */
export const useSideTabbed = () => usePanel().tabs.length > 1;

/** The panel's top row. The shown tab's own controls sit at its end. */
export function SidePanelTabs({ tab, controls }: { tab: "page" | "chat"; controls?: ReactNode }) {
  const { tabs, side, activity } = usePanel();
  const overlay = useOverlayPanel();
  // Each box keeps its own tab selected while it is hidden behind the other.
  const value = tab === "chat" ? "chat" : side?.view;
  const docked = useContext(DockedPaneContext);
  const slot = useSelector(sidePanelHeaderSlot, element => element);
  if (tabs.length < 2 && !controls && !overlay) return null;
  const row = <div data-side-tabs className={docked && slot ? "flex h-full min-w-0 flex-1 items-center gap-1 px-2" : "flex h-9 shrink-0 items-center gap-1 px-2"}>
    {tabs.length > 1 && <Tabs value={value} onValueChange={next => {
      const keyboard = document.activeElement?.matches("[role=tab]:focus-visible");
      openTab(next as SideTab);
      if (keyboard) focusSelectedTab();
    }}>
      <TabsList aria-label="Side panel">
        {tabs.map(item => {
          const Icon = ICONS[item];
          return <TabsTab key={item} value={item}
            aria-label={item === "chat" && value !== "chat" && activity ? `Chat, ${ACTIVITY[activity]}` : undefined}>
            <Icon aria-hidden="true" />{NAMES[item]}
            {item === "chat" && value !== "chat" && activity && dot(activity, "top-0.5 right-0.5")}
          </TabsTab>;
        })}
      </TabsList>
    </Tabs>}
    <div className="ml-auto flex shrink-0 gap-0.5">
      {controls}
      {overlay && <ToolButton label="Close side panel" onClick={closePanel}><X /></ToolButton>}
    </div>
  </div>;
  // Docked, the row sits in the header above the panel, beside the panel's button.
  return docked && slot ? createPortal(row, slot) : row;
}

/** The header's one button for the panel. */
export function SidePanelButton() {
  const { tabs, value, activity } = usePanel();
  if (!tabs.length) return null;
  const shown = !!value;
  const only = tabs.length === 1 ? tabs[0] : undefined;
  const what = only === "files" ? "files" : only === "chat" ? "chat" : "side panel";
  const hidden = !shown && activity;
  const label = `${shown ? "Hide" : "Show"} ${what}${hidden ? `, chat ${ACTIVITY[activity]}` : ""}`;
  const shortcut = only === "files" ? "pdf.toggle-pane" : only === "chat" ? "agent.toggle" : undefined;
  return <ToolButton label={label} hint={shortcut && formatKeys(action(shortcut).keys)} pressed={shown} onClick={togglePanel} className="relative">
    <PanelRight />
    {hidden && dot(activity, "top-1 right-1")}
  </ToolButton>;
}
