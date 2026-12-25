// "Set up": what an agent is missing, and installing it. The desktop app does
// the work and only when asked; nothing here runs while the feature is off.
import { createStore } from "@tanstack/react-store";
import { Channel, invoke } from "@tauri-apps/api/core";
import { AGENT_NAMES, agentSettings, type AgentId } from "./settings.ts";

export type Piece = "cli" | "node" | "connector";
export type Probe = {
  state: "ready" | "setup" | "unsupported";
  /** The CLI's version, when it is too old. */
  version?: string | null;
  minimum?: string;
  missing?: Piece[];
  megabytes?: number;
};
export type SetupEvent = { type: "step"; piece: Piece } | { type: "progress"; percent: number };
export type SetupRuntime = {
  probe: (agent: AgentId) => Promise<Probe>;
  /** Rejects with a code from `PROBLEMS`. */
  run: (agent: AgentId, onEvent: (event: SetupEvent) => void) => Promise<void>;
  /** The set up this window has going, for a page that was reloaded. */
  status: () => Promise<{ agent: AgentId; piece?: Piece | null; percent?: number | null } | null>;
  cancel: () => Promise<void>;
};

const tauri: SetupRuntime = {
  probe: agent => invoke<Probe>("agent_probe", { agent }),
  run(agent, onEvent) {
    const events = new Channel<SetupEvent>();
    events.onmessage = onEvent;
    return invoke("agent_setup", { agent, events });
  },
  status: () => invoke("agent_setup_status"),
  cancel: () => invoke("agent_setup_cancel"),
};

let runtime = tauri;
export function setSetupRuntime(next: SetupRuntime) { runtime = next; }

export type SetupState = {
  /** The agent being set up. */
  running?: AgentId;
  piece?: Piece;
  /** Of the current download, where known. */
  percent?: number;
  failed?: { agent: AgentId; text: string };
};

export const setup = createStore<SetupState>({});

/** What is shown after Cancel, which is not a failure. */
export const CANCELLED = "Set up cancelled.";

const PROBLEMS: Record<string, string> = {
  offline: "Could not download. Check your connection and try again.",
  disk: "There is not enough free disk space.",
  damaged: "A download was damaged, so it was not installed.",
  blocked: "Your computer blocked the installer.",
  installer: "The installer did not finish.",
  unsupported: "Set up needs Node.js 22 or newer installed on this computer.",
  busy: "Another set up is already running.",
  cancelled: CANCELLED,
};

let cancelled = false;

/** True once everything the agent needs is there. */
export async function startSetup(agent: AgentId) {
  if (!agentSettings.state.enabled || setup.state.running) return false;
  cancelled = false;
  setup.setState((): SetupState => ({ running: agent }));
  try {
    await runtime.run(agent, event => {
      // A cancel pressed before the app had started on it.
      if (cancelled) void runtime.cancel().catch(() => {});
      setup.setState((state): SetupState => event.type === "step"
        ? { running: agent, piece: event.piece }
        : { ...state, percent: event.percent });
    });
    setup.setState((): SetupState => ({}));
    return !cancelled;
  } catch (error) {
    const text = PROBLEMS[cancelled ? "cancelled" : String(error)] ?? PROBLEMS.installer;
    setup.setState((): SetupState => agentSettings.state.enabled ? { failed: { agent, text } } : {});
    return false;
  }
}

let following = false;

/** Shows a set up that a reload lost track of, with Cancel, until it ends. */
export async function resumeSetup(every = 500) {
  if (!agentSettings.state.enabled || setup.state.running || following) return;
  following = true;
  try {
    let status = await runtime.status();
    if (!status || setup.state.running) return;
    cancelled = false;
    const agent = status.agent;
    while (status?.agent === agent) {
      const { piece, percent } = status;
      setup.setState((): SetupState => ({ running: agent, piece: piece ?? undefined, percent: percent ?? undefined }));
      await new Promise(resolve => setTimeout(resolve, every));
      status = await runtime.status();
    }
    setup.setState((): SetupState => cancelled && agentSettings.state.enabled ? { failed: { agent, text: CANCELLED } } : {});
  } catch {
    // The app cannot say; the probe still shows what is missing.
    if (following && setup.state.running) setup.setState((): SetupState => ({}));
  } finally {
    following = false;
  }
}

export function cancelSetup() {
  if (!setup.state.running) return;
  cancelled = true;
  void runtime.cancel().catch(() => {});
}

export async function checkSetup(agent: AgentId) {
  if (!agentSettings.state.enabled) return;
  return runtime.probe(agent).catch(() => undefined);
}

/** What Set up is about to install, and roughly how much that downloads. */
export function setupPercent({ piece, percent }: SetupState) {
  return (piece === "node" || piece === "cli") && percent && percent < 100 ? `${percent}%` : undefined;
}

export function setupSummary(agent: AgentId, probe: Probe) {
  const name = AGENT_NAMES[agent], size = probe.megabytes ?? 0;
  const names = (probe.missing ?? []).map(piece => ({ cli: name, node: "Node.js", connector: `the ${name} connector` })[piece]);
  if (!names.length) return;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `Set up installs ${list}. About ${size < 20 ? size : Math.round(size / 10) * 10} MB to download.`;
}

/** The step's name, without the percentage, which changes too often to be read out. */
export function setupStep(agent: AgentId, { piece, percent }: SetupState) {
  if (piece === "cli") return `Installing ${AGENT_NAMES[agent]}`;
  if (piece === "connector") return "Installing the connector";
  if (piece === "node") return percent === 100 ? "Unpacking Node.js" : "Downloading Node.js";
  return "Checking what is needed";
}

// Turning the feature off stops it.
agentSettings.subscribe(() => {
  if (agentSettings.state.enabled) return;
  cancelSetup();
  if (!setup.state.running) setup.setState((): SetupState => ({}));
});
