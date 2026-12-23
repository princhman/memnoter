// The chat itself. It lasts as long as the app window.
import { createStore } from "@tanstack/react-store";
import { AgentExit, openSession, tauriRuntime, type ModelChoice, type Probe, type Runtime, type Session } from "./session.ts";
import { AGENT_NAMES, agentSettings, setAgentSettings, type AgentId } from "./settings.ts";
import type { AgentHost } from "./tools.ts";

export type Message =
  | { id: number; type: "user"; text: string }
  | { id: number; type: "assistant"; text: string }
  | { id: number; type: "error"; text: string }
  | { id: number; type: "activity"; text: string; failed?: string }
  | { id: number; type: "approval"; text: string; state: "pending" | "allowed" | "denied" };

export type Chat = { status: "idle" | "starting" | "running"; progress?: string; messages: Message[]; model?: ModelChoice };

export const chat = createStore<Chat>({ status: "idle", messages: [] });

let runtime = tauriRuntime;
let host: AgentHost;
let session: Session | undefined;
let sessionAgent: AgentId;
let turn: AbortController | undefined;
let serial = 0;
// Bumped by every new chat, so an old turn cannot write into it.
let generation = 0;
const answers = new Map<number, (allowed: boolean) => void>();

agentSettings.subscribe(() => { if (!agentSettings.state.enabled) newChat(); });

export function setAgentHost(next: AgentHost) { host = next; }
export function setAgentRuntime(next: Runtime) { runtime = next; }

type NewMessage = Message extends infer M ? M extends Message ? Omit<M, "id"> : never : never;

function push(message: NewMessage) {
  const id = ++serial;
  chat.setState(state => ({ ...state, messages: [...state.messages, { ...message, id } as Message] }));
  return id;
}

const patch = (values: Partial<Chat>) => chat.setState(state => ({ ...state, ...values }));

export function answer(id: number, allowed: boolean) {
  const resolve = answers.get(id);
  if (!resolve) return;
  answers.delete(id);
  chat.setState(state => ({ ...state, messages: state.messages.map(message => message.id === id && message.type === "approval" ? { ...message, state: allowed ? "allowed" : "denied" } : message) }));
  resolve(allowed);
}

export function denyPending() {
  for (const id of [...answers.keys()]) answer(id, false);
}

const hooks = {
  host: () => host,
  level: () => agentSettings.state.approval,
  turn: () => turn?.signal,
  approve: (ask: string, signal: AbortSignal) => new Promise<boolean>(resolve => {
    if (signal.aborted) return resolve(false);
    const id = push({ type: "approval", text: ask, state: "pending" });
    answers.set(id, resolve);
  }),
  activity: (text: string, failed?: string) => { push({ type: "activity", text, failed }); },
};

function appendText(chunk: string) {
  chat.setState(state => {
    const last = state.messages[state.messages.length - 1];
    const messages: Message[] = last?.type === "assistant"
      ? [...state.messages.slice(0, -1), { ...last, text: last.text + chunk }]
      : [...state.messages, { id: ++serial, type: "assistant", text: chunk }];
    return { ...state, messages };
  });
}

const signInCommand: Record<AgentId, string> = { claude: "claude", codex: "codex login" };

function probeProblem(agent: AgentId, probe: Probe) {
  const name = AGENT_NAMES[agent];
  if (probe.state === "cli-missing") return `${name} is not installed. Install it, sign in from a terminal, then try again.`;
  if (probe.state === "cli-old") return `${name} ${probe.version} is too old. Update to ${probe.minimum} or newer.`;
  if (probe.state === "node-missing") return "Node.js 22 or newer with npm is needed. Install it and try again.";
}

export function errorMessage(agent: AgentId, error: unknown) {
  const name = AGENT_NAMES[agent];
  if (error instanceof AgentExit) {
    const tail = error.stderr.trim().split("\n").slice(-3).join("\n");
    return `${name} stopped unexpectedly. Send your message again to restart it.${tail ? `\n\n${tail}` : ""}`;
  }
  const failure = error as { code?: number; message?: string; data?: unknown } | string;
  const message = typeof failure === "string" ? failure : failure.message ?? String(failure);
  const data = typeof failure === "string" || failure.data === undefined ? "" : typeof failure.data === "string" ? failure.data : JSON.stringify(failure.data);
  const all = `${message} ${data}`;
  const detail = (typeof failure !== "string" && (failure.data as { message?: string; details?: string })?.message) || (failure as { data?: { details?: string } }).data?.details || message;
  if (/usage limit|usageLimit|rate limit|quota|hit your (\w+ )?limit/i.test(all)) return `${name} has reached its usage limit. ${detail}`;
  if ((typeof failure !== "string" && failure.code === -32000) || /authentication|not logged in|please (run )?\/?log ?in|\b401\b|auth required/i.test(all)) {
    return `${name} is signed out. Run \`${signInCommand[agent]}\` in a terminal and sign in, then try again.`;
  }
  if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network|fetch failed|offline|stream disconnected|connection error/i.test(all)) {
    return `Could not reach ${agent === "claude" ? "Anthropic" : "OpenAI"}. Check your connection and try again.`;
  }
  return `${name}: ${detail}`;
}

async function start(agent: AgentId, current: number) {
  const probe = await runtime.probe(agent);
  const problem = probeProblem(agent, probe);
  if (problem) throw problem;
  if (probe.state === "not-installed") {
    patch({ progress: `Downloading the ${AGENT_NAMES[agent]} adapter` });
    await runtime.install(agent);
  }
  if (current !== generation) return;
  patch({ progress: `Starting ${AGENT_NAMES[agent]}` });
  let opened: Session | undefined;
  opened = await openSession(agent, runtime, hooks, {
    text: chunk => { if (current === generation) appendText(chunk); },
    closed: () => { if (session && session === opened) { session = undefined; denyPending(); } },
  });
  // A new chat or toggle-off happened while it was starting.
  if (current !== generation) { await opened.close(); return; }
  session = opened;
  sessionAgent = agent;
  patch({ model: session.model() });
}

let starting: { generation: number; agent: AgentId; promise: Promise<void> } | undefined;

/** Starts the chosen agent if it is not running. It costs no model turn. */
function ensureSession() {
  const agent = agentSettings.state.agent;
  if (session && sessionAgent === agent) return Promise.resolve();
  if (starting?.generation !== generation || starting.agent !== agent) {
    const current = generation;
    const attempt = { generation: current, agent, promise: closeSession().then(() => start(agent, current)) };
    starting = attempt;
    void attempt.promise.catch(() => {}).then(() => {
      if (starting === attempt) starting = undefined;
      if (attempt.generation === generation) patch({ progress: undefined });
    });
  }
  return starting.promise;
}

/** Called when the panel shows, so the model can be chosen before asking. */
export function prepare() {
  const current = generation, agent = agentSettings.state.agent;
  void ensureSession().catch(error => {
    // A message already waiting on it reports the failure itself.
    if (current === generation && chat.state.status === "idle") push({ type: "error", text: errorMessage(agent, error) });
  });
}

function contextBlock() {
  return `<context>What the user is looking at now (use get_context to refresh): ${JSON.stringify(host.context())}</context>`;
}

export async function send(text: string) {
  if (chat.state.status !== "idle" || !text.trim()) return;
  const agent = agentSettings.state.agent;
  const current = generation;
  push({ type: "user", text });
  patch({ status: "starting" });
  try {
    await ensureSession();
    if (current !== generation || !session) return;
    turn = new AbortController();
    patch({ status: "running", progress: undefined });
    const replies = chat.state.messages.length;
    const reason = await session.prompt(contextBlock(), text);
    if (current !== generation) return;
    if (reason === "refusal") push({ type: "error", text: `${AGENT_NAMES[agent]} declined to answer that.` });
    else if (reason !== "cancelled" && chat.state.messages.length === replies) push({ type: "error", text: `${AGENT_NAMES[agent]} returned no answer. Try again.` });
  } catch (error) {
    if (current === generation && !turn?.signal.aborted) push({ type: "error", text: errorMessage(agent, error) });
  } finally {
    if (current === generation) {
      turn?.abort();
      turn = undefined;
      denyPending();
      patch({ status: "idle", progress: undefined });
    }
  }
}

export function stop() {
  turn?.abort();
  denyPending();
  void session?.cancel();
  if (chat.state.status === "starting") newSession();
}

async function closeSession() {
  const closing = session;
  session = undefined;
  await closing?.close();
}

/** Ends the agent process; the messages stay. */
function newSession() {
  generation++;
  turn?.abort();
  turn = undefined;
  denyPending();
  void closeSession();
  patch({ status: "idle", progress: undefined, model: undefined });
}

export function newChat() {
  newSession();
  patch({ messages: [] });
}

export function chooseAgent(agent: AgentId) {
  if (agent === agentSettings.state.agent) return;
  newChat();
  setAgentSettings({ agent });
  prepare();
}

export async function chooseModel(value: string) {
  if (!session) return;
  try {
    await session.setModel(value);
    patch({ model: session.model() });
  } catch (error) { push({ type: "error", text: errorMessage(sessionAgent, error) }); }
}
