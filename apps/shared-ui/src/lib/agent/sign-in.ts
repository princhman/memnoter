// Signing in to the user's own CLI. The CLI does all of it; Memnoter starts it,
// offers the page it prints, and asks its status command how it went.
import { createStore } from "@tanstack/react-store";
import { Channel, invoke } from "@tauri-apps/api/core";
import { agentSettings, type AgentId } from "./settings.ts";

export type SignInMethod = "subscription" | "console" | "sso";
export type Account = "signed-in" | "signed-out" | "missing" | "unknown";
export type SignInEvent = { type: "link"; url: string } | { type: "exit"; ok: boolean };
export type SignInRuntime = {
  account: (agent: AgentId) => Promise<Account>;
  start: (agent: AgentId, method: SignInMethod, onEvent: (event: SignInEvent) => void) => Promise<{ send: (code: string) => Promise<void>; stop: () => Promise<void> }>;
};

const tauri: SignInRuntime = {
  account: agent => invoke<Account>("agent_account", { agent }),
  async start(agent, method, onEvent) {
    const events = new Channel<SignInEvent>();
    events.onmessage = onEvent;
    const id = await invoke<number>("agent_sign_in", { agent, method, events });
    return { send: line => invoke("agent_send", { id, line }), stop: () => invoke("agent_stop", { id }) };
  },
};

let runtime = tauri;
export function setSignInRuntime(next: SignInRuntime) { runtime = next; }

export type SignInState = {
  /** The agent whose sign-in is running. */
  waiting?: AgentId;
  /** Its sign-in page, for when the browser did not open. */
  link?: string;
  /** Why the last one ended without signing in. */
  failed?: { agent: AgentId; text: string };
};

export const signIn = createStore<SignInState>({});

let current: { stop: () => void; send?: (code: string) => Promise<void> } | undefined;

const unfinished = (agent: AgentId, text = "Sign-in did not finish. Try again.") => ({ failed: { agent, text } });

/** True once the CLI finished and says it is signed in. */
export async function startSignIn(agent: AgentId, method: SignInMethod = "subscription") {
  if (!agentSettings.state.enabled || signIn.state.waiting) return false;
  signIn.setState((): SignInState => ({ waiting: agent }));
  let stopped = false;
  let handle: Awaited<ReturnType<SignInRuntime["start"]>> | undefined;
  let finish!: (ok: boolean) => void;
  const exited = new Promise<boolean>(resolve => { finish = resolve; });
  const attempt: NonNullable<typeof current> = current = {
    stop: () => { stopped = true; void handle?.stop().catch(() => {}); finish(false); },
  };
  let ok = false, problem: string | undefined;
  try {
    handle = await runtime.start(agent, method, event => {
      if (event.type === "exit") finish(event.ok);
      else if (current === attempt) signIn.setState(state => ({ ...state, link: event.url }));
    });
    // Cancelled while it was still starting.
    if (stopped) void handle.stop().catch(() => {});
    else {
      attempt.send = handle.send;
      ok = await exited && !stopped && await runtime.account(agent) === "signed-in";
    }
  } catch (error) {
    if (error === "cli-missing") problem = "The command line tool was not found.";
  }
  // Cancelled: that already said so.
  if (current !== attempt) return false;
  current = undefined;
  signIn.setState((): SignInState => ok ? {} : unfinished(agent, problem));
  return ok;
}

export function cancelSignIn() {
  const attempt = current, agent = signIn.state.waiting;
  if (!attempt || !agent) return;
  current = undefined;
  attempt.stop();
  signIn.setState((): SignInState => unfinished(agent, "Sign-in cancelled."));
}

/** A new turn leaves the last sign-in's ending behind. */
export function forgetSignInFailure() {
  if (signIn.state.failed) signIn.setState((): SignInState => ({}));
}

/** The code the sign-in page shows when it cannot return here by itself. */
export async function sendSignInCode(code: string) {
  await current?.send?.(code.trim()).catch(() => {});
}

export async function checkAccount(agent: AgentId) {
  if (!agentSettings.state.enabled) return;
  return runtime.account(agent).catch((): Account => "unknown");
}

// Turning the feature off ends it, in every window.
agentSettings.subscribe(() => {
  if (agentSettings.state.enabled) return;
  cancelSignIn();
  signIn.setState((): SignInState => ({}));
});
