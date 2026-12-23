// What the rest of the app sees of the agent chat. With the setting off this
// renders nothing, and the chat's code is never loaded.
import { lazy, Suspense, useCallback, useEffect } from "react";
import { useSelector } from "@tanstack/react-store";
import { MessageSquare } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { agentPanel, agentSettings, setAgentPanel } from "@/lib/agent/settings";
import { isTauri } from "@/lib/backend";
import { useCommand } from "@/lib/commands";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";

const AgentPanel = lazy(() => import("./panel"));

const useEnabled = () => useSelector(agentSettings, state => state.enabled) && isTauri();
const toggle = () => setAgentPanel({ open: !agentPanel.state.open });

export function AgentButton() {
  const enabled = useEnabled();
  const open = useSelector(agentPanel, state => state.open);
  if (!enabled) return null;
  return <ToolButton label={open ? "Hide agent chat" : "Agent chat"} hint={formatKeys(action("agent.toggle").keys)} pressed={open} onClick={toggle}><MessageSquare /></ToolButton>;
}

function Enabled() {
  const open = useSelector(agentPanel, state => state.open);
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
  return open ? <Suspense><AgentPanel /></Suspense> : null;
}

export function AgentDock() {
  return useEnabled() ? <Enabled /> : null;
}
