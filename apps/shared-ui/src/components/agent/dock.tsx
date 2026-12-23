// What the rest of the app sees of the agent chat. With the setting off this
// renders nothing, and the chat's code is never loaded.
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { MessageSquare } from "lucide-react";
import { useChatEnabled } from "@/components/side-panel-tabs";
import { agentPanel } from "@/lib/agent/settings";
import { useCommand } from "@/lib/commands";
import { action, matchesShortcut } from "@/lib/shortcuts";
import { toggleTab } from "@/lib/side-panel";

const AgentPanel = lazy(() => import("./panel"));

const toggle = () => toggleTab("chat");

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
  return useChatEnabled() ? <Enabled /> : null;
}
