// What the rest of the app sees of the agent chat. With the setting off this
// renders nothing, and the chat's code is never loaded.
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { MessageSquare } from "lucide-react";
import { ResizablePdfPane } from "@/components/resizable-pdf-pane";
import { SidePanelTabs, useChatEnabled } from "@/components/side-panel-tabs";
import { agentPanel } from "@/lib/agent/settings";
import { useCommand } from "@/lib/commands";
import { action, matchesShortcut } from "@/lib/shortcuts";
import { setPanelWidth, toggleTab, usePanelWidth } from "@/lib/side-panel";

const AgentPanel = lazy(() => import("./panel"));

const toggle = () => toggleTab("chat");

/** Holds the panel and its tabs while the chat's code arrives. */
function Loading() {
  const width = usePanelWidth();
  return <ResizablePdfPane chat width={width} onWidthChange={setPanelWidth} label="Agent chat" dividerLabel="Resize agent chat">
    <SidePanelTabs tab="chat" />
  </ResizablePdfPane>;
}

function Enabled() {
  const open = useSelector(agentPanel, state => state.open);
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) setMounted(true);
  const run = useCallback(toggle, []);
  useCommand({ ...action("agent.toggle"), icon: MessageSquare, keywords: ["claude", "codex", "assistant", "ai"], run });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if (event.repeat || !matchesShortcut(event, action("agent.toggle").keys)) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  return mounted ? <Suspense fallback={open ? <Loading /> : null}><AgentPanel visible={open} /></Suspense> : null;
}

export function AgentDock() {
  return useChatEnabled() ? <Enabled /> : null;
}
