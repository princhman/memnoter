// The agent chat's preferences. Kept apart from the app store, and tiny, so the
// rest of the app can ask whether the feature is on without loading it.
import { createStore, useSelector } from "@tanstack/react-store";
import { isSecondaryWindow } from "../backend.ts";

export type AgentId = "claude" | "codex";
export type ApprovalLevel = "all" | "delete" | "never";
export type AgentSettings = { enabled: boolean; agent: AgentId; approval: ApprovalLevel };

export const AGENT_NAMES: Record<AgentId, string> = { claude: "Claude Code", codex: "Codex" };

const KEY = "agent-settings";

function load(): AgentSettings {
  let saved: Partial<AgentSettings> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { /* Use the defaults. */ }
  return {
    enabled: saved.enabled === true,
    agent: saved.agent === "codex" ? "codex" : "claude",
    approval: saved.approval === "all" || saved.approval === "never" ? saved.approval : "delete",
  };
}

export const agentSettings = createStore<AgentSettings>(load());

export function setAgentSettings(patch: Partial<AgentSettings>) {
  agentSettings.setState(old => ({ ...old, ...patch }));
  try { localStorage.setItem(KEY, JSON.stringify(agentSettings.state)); } catch { /* Lasts until restart. */ }
}

// Another window changed them.
if (typeof window !== "undefined") window.addEventListener?.("storage", event => { if (event.key === KEY) agentSettings.setState(load); });

// The window's one side panel shows Files or the chat. `open` means the chat.
const PANEL_KEY = "agent-panel";

function panelStorage() {
  return isSecondaryWindow() ? sessionStorage : localStorage;
}

function loadPanel() {
  let saved: { open?: unknown; width?: unknown } = {};
  try { saved = JSON.parse(panelStorage().getItem(PANEL_KEY) ?? "{}"); } catch { /* Use the defaults. */ }
  return {
    open: saved.open === true,
    width: typeof saved.width === "number" && Number.isFinite(saved.width) ? saved.width : 400,
    /** Counts the times the user closed the panel, which denies what is waiting. */
    closed: 0,
    /** What a hidden chat is doing, for its button. */
    activity: undefined as "running" | "waiting" | undefined,
  };
}

export const agentPanel = createStore(loadPanel());

export function setAgentPanel(patch: Partial<typeof agentPanel.state>) {
  agentPanel.setState(old => ({ ...old, ...patch }));
  try { panelStorage().setItem(PANEL_KEY, JSON.stringify({ open: agentPanel.state.open, width: agentPanel.state.width })); } catch { /* Lasts until restart. */ }
}

/** Switches the panel to Files; the chat carries on behind it. */
export function hideChat() {
  if (agentPanel.state.open) setAgentPanel({ open: false });
}

export function closeChat() {
  setAgentPanel({ open: false, closed: agentPanel.state.closed + 1 });
}

export const chatShowing = () => agentSettings.state.enabled && agentPanel.state.open;

export function useChatShowing() {
  const enabled = useSelector(agentSettings, state => state.enabled);
  return useSelector(agentPanel, state => state.open) && enabled;
}
