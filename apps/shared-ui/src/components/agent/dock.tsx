// What the rest of the app sees of the agent chat. With the setting off this
// renders nothing, and the chat's code is never loaded.
import { lazy, Suspense, useCallback, useEffect, useState, type ComponentType } from "react";
import { useSelector } from "@tanstack/react-store";
import { MessageSquare } from "lucide-react";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { SidePanelTabs, useChatEnabled } from "@/components/side-panel-tabs";
import { agentPanel } from "@/lib/agent/settings";
import { useCommand } from "@/lib/commands";
import { action, matchesShortcut } from "@/lib/shortcuts";
import { clearOutline, setPanelWidth, toggleTab, usePanelWidth } from "@/lib/side-panel";

// Fetched while idle, so the first opening has it all.
let Loaded: ComponentType<{ visible: boolean }> | undefined;
const load = () => import("./panel").then(module => { Loaded = module.default; return module; });
const Fetched = lazy(load);

const toggle = () => toggleTab("chat");

/** Holds the panel and its tabs while the chat's code arrives. */
function Loading() {
  const width = usePanelWidth();
  return <ResizablePdfPane chat paneRef={clearOutline} width={width} onWidthChange={setPanelWidth} label="Agent chat" dividerLabel="Resize agent chat">
    <SidePanelTabs tab="chat" />
  </ResizablePdfPane>;
}

function Enabled() {
  const open = useSelector(agentPanel, state => state.open);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  // Which component is mounted never changes, so the chat is never restarted.
  const [AgentPanel, setPanel] = useState<ComponentType<{ visible: boolean }>>();
  if (mounted && !AgentPanel) setPanel(() => Loaded ?? Fetched);
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 1000));
    idle(() => void load().catch(() => {}));
  }, []);
  const run = useCallback(toggle, []);
  useCommand({ ...action("agent.toggle"), icon: MessageSquare, keywords: ["claude", "codex", "assistant", "ai"], run });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented || !matchesShortcut(event, action("agent.toggle").keys)) return;
      // The same keys justify text in the Word and slides editors, and a dialog keeps its own.
      if (event.target instanceof Element && event.target.closest(".word-editor, .presentation-editor")) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  return AgentPanel ? <Suspense fallback={open ? <Loading /> : null}><AgentPanel visible={open} /></Suspense> : null;
}

export function AgentDock() {
  return useChatEnabled() ? <Enabled /> : null;
}
