// What the rest of the app sees of the agent chat. With the setting off this
// renders nothing, and the chat's code is never loaded.
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { MessageSquare } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { agentPanel, agentSettings, closeChat, setAgentPanel, useChatShowing } from "@/lib/agent/settings";
import { isTauri } from "@/lib/backend";
import { useCommand } from "@/lib/commands";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";

const AgentPanel = lazy(() => import("./panel"));

const useEnabled = () => useSelector(agentSettings, state => state.enabled) && isTauri();
const toggle = () => agentPanel.state.open ? closeChat() : setAgentPanel({ open: true });

const ACTIVITY = { running: "replying", waiting: "waiting for approval" };

export function AgentButton() {
  const enabled = useEnabled();
  const open = useChatShowing();
  const activity = useSelector(agentPanel, state => state.activity);
  if (!enabled) return null;
  const hidden = !open && activity;
  const label = open ? "Hide agent chat" : hidden ? `Agent chat, ${ACTIVITY[activity]}` : "Agent chat";
  return <ToolButton label={label} hint={formatKeys(action("agent.toggle").keys)} pressed={open} onClick={toggle} className="relative">
    <MessageSquare />
    {hidden && <span aria-hidden="true" className={`absolute top-1 right-1 size-2 rounded-full bg-primary ${activity === "running" ? "animate-pulse motion-reduce:animate-none" : ""}`} />}
  </ToolButton>;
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
  return mounted ? <Suspense><AgentPanel visible={open} /></Suspense> : null;
}

export function AgentDock() {
  return useEnabled() ? <Enabled /> : null;
}
