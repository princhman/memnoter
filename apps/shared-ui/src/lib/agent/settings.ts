// The agent chat's preferences. Kept apart from the app store, and tiny, so the
// rest of the app can ask whether the feature is on without loading it.
import { createStore } from "@tanstack/react-store";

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
