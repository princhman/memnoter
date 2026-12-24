// The chat on screen, and the past ones kept on this device.
import { createStore } from "@tanstack/react-store";
import { AgentExit, deleteSession, openSession, tauriRuntime, type ModelChoice, type Probe, type Runtime, type Session } from "./session.ts";
import { AGENT_NAMES, agentPanel, agentSettings, setAgentPanel, setAgentSettings, type AgentId } from "./settings.ts";
import { listChats, readChat, titleFrom, writeChat, type ChatMeta } from "./history.ts";
import type { Approval, Step, StepEnd } from "./mcp.ts";
import { partsText, type Part } from "./mention-parts.ts";
import { referenceBlock } from "./references.ts";
import { newTurn } from "./tools.ts";
import type { JSONContent } from "@tiptap/core";
import type { AgentHost, OpenTarget, ToolKind } from "./tools.ts";
import { windowViewStorage } from "../backend.ts";
import { registerFlusher } from "../write-lifecycle.ts";

export type Message =
  | { id: number; type: "user"; text: string; parts?: Part[] }
  | { id: number; type: "assistant"; text: string }
  | { id: number; type: "error"; text: string }
  | { id: number; type: "notice"; text: string }
  | { id: number; type: "step"; label: string; kind: ToolKind; state: "running" | "done" | "failed"; failed?: string; target?: OpenTarget }
  | ({ id: number; type: "approval"; state: "pending" | "allowed" | "denied" } & Approval);

export type Chat = {
  /** Set once the first message is sent; an empty chat is not kept. */
  id?: string;
  title: string;
  agent?: AgentId;
  status: "idle" | "starting" | "running";
  progress?: string;
  messages: Message[];
  model?: ModelChoice;
  view: "chat" | "history";
  history?: ChatMeta[];
  /** The message box's document. */
  draft?: JSONContent;
  /** Parts of the page the user took out of the context. */
  excluded: string[];
  saveError?: string;
};

const MODELS = "agent-models:";
const LAST = "agent-chat-last";

// The models seen last time, so one can be picked before the agent starts.
function cachedModel(agent: AgentId): ModelChoice | undefined {
  try { return JSON.parse(localStorage.getItem(MODELS + agent) ?? "null") ?? undefined; } catch { return undefined; }
}

function keepModel(agent: AgentId, model: ModelChoice) {
  try { localStorage.setItem(MODELS + agent, JSON.stringify(model)); } catch { /* Asked again next time. */ }
}

function keepLast(id: string | undefined) {
  try {
    if (id) windowViewStorage().setItem(LAST, id);
    else windowViewStorage().removeItem(LAST);
  } catch { /* The last chat just does not reopen. */ }
}

const blank = (): Chat => ({ title: "", status: "idle", messages: [], view: "chat", excluded: [], model: cachedModel(agentSettings.state.agent) });

export const chat = createStore<Chat>(blank());

let runtime = tauriRuntime;
let host: AgentHost;
let session: Session | undefined;
let sessionAgent: AgentId;
let meta: ChatMeta | undefined;
let turn: AbortController | undefined;
let serial = 0;
// Bumped by every change of chat, so an old turn cannot write into it.
let generation = 0;
let restored = false;
const answers = new Map<number, (allowed: boolean) => void>();

export const shownAgent = () => chat.state.agent ?? agentSettings.state.agent;

type NewMessage = Message extends infer M ? M extends Message ? Omit<M, "id"> : never : never;

const patch = (values: Partial<Chat>) => chat.setState(state => ({ ...state, ...values }));
const change = (update: (messages: Message[]) => Message[]) => chat.setState(state => ({ ...state, messages: update(state.messages) }));

function push(message: NewMessage) {
  const id = ++serial;
  change(messages => [...messages, { ...message, id } as Message]);
  return id;
}

// Saving. Writes run one after another, the last one always winning.
let saved: Message[] | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let writes = Promise.resolve();

export function flush() {
  clearTimeout(timer);
  timer = undefined;
  if (!meta || chat.state.messages === saved) return writes;
  const snapshot = { ...meta }, messages = saved = chat.state.messages, chats = runtime.chats;
  writes = writes.then(() => writeChat(chats, snapshot, messages)).then(
    () => { if (chat.state.saveError) patch({ saveError: undefined }); },
    error => {
      saved = undefined;
      patch({ saveError: `This chat is not saved. ${error instanceof Error ? error.message : String(error)}` });
    });
  return writes;
}

registerFlusher("agent-chats", flush);

chat.subscribe(() => {
  if (meta && chat.state.messages !== saved && !timer) timer = setTimeout(() => void flush(), 500);
  const activity = chat.state.messages.some(message => message.type === "approval" && message.state === "pending") ? "waiting"
    : chat.state.status !== "idle" ? "running" : undefined;
  if (activity !== agentPanel.state.activity) setAgentPanel({ activity });
});

export function answer(id: number, allowed: boolean) {
  const resolve = answers.get(id);
  if (!resolve) return;
  answers.delete(id);
  change(messages => messages.map(message => message.id === id && message.type === "approval" ? { ...message, state: allowed ? "allowed" : "denied" } : message));
  resolve(allowed);
}

export function denyPending() {
  for (const id of [...answers.keys()]) answer(id, false);
}

const hooks = {
  host: () => host,
  level: () => agentSettings.state.approval,
  turn: () => turn?.signal,
  approve: (approval: Approval, signal: AbortSignal) => new Promise<boolean>(resolve => {
    if (signal.aborted) return resolve(false);
    const id = push({ type: "approval", ...approval, state: "pending" });
    answers.set(id, resolve);
  }),
  step: ({ label, kind }: Step) => {
    const id = push({ type: "step", label, kind, state: "running" });
    return ({ failed, target }: StepEnd) => change(messages => messages.map(message =>
      message.id === id && message.type === "step" ? { ...message, state: failed ? "failed" : "done", failed, target } : message));
  },
};

function appendText(chunk: string) {
  change(messages => {
    const last = messages[messages.length - 1];
    return last?.type === "assistant"
      ? [...messages.slice(0, -1), { ...last, text: last.text + chunk }]
      : [...messages, { id: ++serial, type: "assistant", text: chunk }];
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

const FORGOTTEN = (agent: AgentId) => `${AGENT_NAMES[agent]} no longer has this conversation. A new message starts without earlier memory.`;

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
  const resume = meta?.sessionId;
  let opened: Session | undefined;
  opened = await openSession(agent, runtime, hooks, {
    text: chunk => { if (current === generation) appendText(chunk); },
    closed: () => { if (session && session === opened) { session = undefined; denyPending(); } },
  }, resume);
  try {
    const wanted = cachedModel(agent)?.current;
    const offered = opened.model();
    if (wanted && offered && wanted !== offered.current && offered.options.some(option => option.value === wanted)) await opened.setModel(wanted);
  } catch (error) { await opened.close(); throw error; }
  // A new chat or toggle-off happened while it was starting.
  if (current !== generation) { await opened.close(); return; }
  session = opened;
  sessionAgent = agent;
  const model = opened.model();
  if (model) keepModel(agent, model);
  patch({ model });
  if (resume && !opened.resumed) {
    // Said above the message that is about to go without the earlier memory.
    const notice: Message = { id: ++serial, type: "notice", text: FORGOTTEN(agent) };
    change(messages => messages[messages.length - 1]?.type === "user"
      ? [...messages.slice(0, -1), notice, messages[messages.length - 1]] : [...messages, notice]);
    if (meta) meta.sessionId = opened.sessionId;
  }
}

let starting: { generation: number; agent: AgentId; promise: Promise<void> } | undefined;

/** Starts the chosen agent if it is not running. It costs no model turn. */
function ensureSession() {
  const agent = shownAgent();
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

function contextBlock() {
  return `<context>What the user is looking at now (use get_context to refresh): ${JSON.stringify(host.context()).replace(/</g, "\\u003c")}</context>`;
}

/** What was mentioned comes back into the context. */
function include(parts: Part[]) {
  const keys = new Set(parts.map(part => typeof part === "string" ? ""
    : `${part.target.kind === "file" || part.target.kind === "pdf-page" ? "file" : "module"}:${part.target.id}`));
  if (chat.state.excluded.some(key => keys.has(key))) patch({ excluded: chat.state.excluded.filter(key => !keys.has(key)) });
}

export async function send(message: string | Part[]) {
  const parts = typeof message === "string" ? undefined : message;
  const text = typeof message === "string" ? message : partsText(message);
  if (chat.state.status !== "idle" || !text.trim()) return;
  newTurn();
  const agent = shownAgent();
  const current = generation;
  if (!meta) {
    meta = { id: crypto.randomUUID(), title: titleFrom(text), agent, createdAt: Date.now(), updatedAt: Date.now() };
    keepLast(meta.id);
    patch({ id: meta.id, title: meta.title, agent });
  }
  meta.updatedAt = Date.now();
  if (parts) include(parts);
  push({ type: "user", text, ...parts?.some(part => typeof part !== "string") && { parts } });
  patch({ status: "starting", view: "chat" });
  try {
    await ensureSession();
    if (current !== generation || !session) return;
    if (meta) meta.sessionId = session.sessionId;
    turn = new AbortController();
    patch({ status: "running", progress: undefined });
    const replies = chat.state.messages.length;
    const references = await referenceBlock(host, parts);
    if (current !== generation || turn.signal.aborted || !session) return;
    const reason = await session.prompt(contextBlock() + references, text);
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
      if (meta) meta.updatedAt = Date.now();
      patch({ status: "idle", progress: undefined });
      saved = undefined;
      await flush();
    }
  }
}

export function stop() {
  turn?.abort();
  denyPending();
  void session?.cancel();
  if (chat.state.status === "starting") endProcess();
}

async function closeSession() {
  const closing = session;
  session = undefined;
  await closing?.close();
}

/** Ends the agent process; the chat stays. */
function endProcess() {
  generation++;
  turn?.abort();
  turn = undefined;
  denyPending();
  void closeSession();
  patch({ status: "idle", progress: undefined });
}

/** Leaves the chat on screen: stops it, saves it and clears. */
function leave() {
  endProcess();
  void flush();
  meta = undefined;
  saved = undefined;
  // What was being typed stays in the box.
  chat.setState(state => ({ ...blank(), history: state.history, view: state.view, draft: state.draft }));
}

export function newChat() {
  leave();
  keepLast(undefined);
  patch({ view: "chat" });
}

export function chooseAgent(agent: AgentId) {
  if (agent === shownAgent()) return;
  newChat();
  setAgentSettings({ agent });
  patch({ model: cachedModel(agent) });
}

export async function chooseModel(value: string) {
  const agent = shownAgent(), model = chat.state.model;
  if (!model) return;
  keepModel(agent, { ...model, current: value });
  patch({ model: { ...model, current: value } });
  if (chat.state.status !== "idle" && !session) return;
  try {
    if (session && sessionAgent === agent) await session.setModel(value);
    else await ensureSession();
  } catch (error) { push({ type: "error", text: errorMessage(agent, error) }); }
}

/** Starts the agent to learn its models, when none were seen yet. */
export async function loadModels() {
  const agent = shownAgent();
  try { await ensureSession(); }
  catch (error) { if (chat.state.status === "idle") push({ type: "error", text: errorMessage(agent, error) }); }
}

export async function openChat(id: string) {
  if (id === chat.state.id) return patch({ view: "chat" });
  leave();
  const current = generation;
  try {
    await writes;
    const stored = await readChat(runtime.chats, id);
    if (current !== generation) return;
    if (!stored) {
      // Gone from disk: an empty chat at launch, a fresh list from history.
      keepLast(undefined);
      return chat.state.view === "history" ? showHistory() : undefined;
    }
    meta = stored.meta;
    saved = stored.messages;
    serial = Math.max(serial, ...stored.messages.map(message => message.id));
    keepLast(id);
    patch({ id, title: meta.title, agent: meta.agent, model: cachedModel(meta.agent), messages: stored.messages, view: "chat" });
  } catch (error) {
    if (current === generation) patch({ view: "chat", saveError: `That chat could not be opened. ${error instanceof Error ? error.message : String(error)}` });
  }
}

/** Reopens the last chat, once, without starting the agent. */
export async function restore() {
  if (restored) return;
  restored = true;
  let last: string | null = null;
  try { last = windowViewStorage().getItem(LAST); } catch { /* Start empty. */ }
  if (last && !chat.state.messages.length) await openChat(last);
}

export async function showHistory() {
  patch({ view: "history" });
  await flush();
  patch({ history: await listChats(runtime.chats).catch(() => []) });
}

export const showChat = () => patch({ view: "chat" });

export async function renameChat(id: string, title: string) {
  const name = title.trim();
  if (!name) return;
  if (meta?.id === id) {
    meta.title = name;
    patch({ title: name });
    saved = undefined;
    await flush();
  } else {
    const stored = await readChat(runtime.chats, id);
    if (stored) await writeChat(runtime.chats, { ...stored.meta, title: name }, stored.messages);
  }
  patch({ history: await listChats(runtime.chats) });
}

/** Returns what to tell the user when the agent keeps its own copy. */
export async function deleteChat(id: string) {
  const target = meta?.id === id ? meta : (await listChats(runtime.chats)).find(item => item.id === id);
  if (meta?.id === id) {
    // Nothing may write it again.
    meta = undefined;
    keepLast(undefined);
    leave();
  }
  await writes;
  await runtime.chats.delete(id);
  patch({ history: await listChats(runtime.chats) });
  if (!target?.sessionId) return;
  const removed = await deleteSession(target.agent, runtime, target.sessionId).catch(() => false);
  if (!removed) return `Deleted here. ${AGENT_NAMES[target.agent]} may still keep its own copy.`;
}

/** Turning the feature off ends the process; the history stays. */
function shutDown() {
  leave();
  // Other windows' agents too, whether or not their chat has noticed yet.
  void runtime.stopAll?.().catch(() => {});
  restored = false;
}

agentSettings.subscribe(() => {
  if (!agentSettings.state.enabled) return shutDown();
  if (!chat.state.agent && chat.state.status === "idle") patch({ model: cachedModel(agentSettings.state.agent) });
});

export function setAgentHost(next: AgentHost) { host = next; }
export function setAgentRuntime(next: Runtime) { runtime = next; }
