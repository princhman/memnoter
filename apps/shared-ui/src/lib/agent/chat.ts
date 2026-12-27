// The chat on screen, and the past ones kept on this device.
import { createStore } from "@tanstack/react-store";
import { AgentExit, deleteSession, openSession, tauriRuntime, type ModelChoice, type Runtime, type Session } from "./session.ts";
import { AGENT_NAMES, agentPanel, agentSettings, setAgentPanel, setAgentSettings, type AgentId } from "./settings.ts";
import { listChats, readChat, titleFrom, writeChat, type ChatMeta } from "./history.ts";
import type { Approval, Step, StepEnd } from "./mcp.ts";
import { partsText, type Part } from "./mention-parts.ts";
import { referenceBlock } from "./references.ts";
import { newTurn } from "./tools.ts";
import { checkAccount, forgetSignInFailure, startSignIn, type SignInMethod } from "./sign-in.ts";
import { startSetup, type Probe } from "./setup.ts";
import type { JSONContent } from "@tiptap/core";
import type { AgentHost, OpenTarget, ToolKind } from "./tools.ts";
import { windowViewStorage } from "../backend.ts";
import { registerFlusher } from "../write-lifecycle.ts";

export type Message =
  | { id: number; type: "user"; text: string; parts?: Part[] }
  | { id: number; type: "assistant"; text: string }
  /** `retry`: the turn it ended changed nothing, so it can be sent again. */
  | { id: number; type: "error"; text: string; retry?: boolean; signedOut?: boolean; setup?: boolean }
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
  tour?: boolean;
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
let restoration: Promise<void> | undefined;
let tour: { moduleId: string; prompt: string; sending: boolean } | undefined;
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

const context = () => tour ? { page: "/$moduleId/", moduleId: tour.moduleId } : host.context();

const hooks = {
  host: () => tour ? { ...host, context } : host,
  allowTool: (name: string, args: Record<string, unknown>) => !tour || name === "get_context" ||
    (name === "read_note" && (args.moduleId === undefined || args.moduleId === tour.moduleId)),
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

/** Something is missing that Set up can install. */
class NeedsSetup {
  text: string;
  constructor(text: string) { this.text = text; }
}

function probeProblem(agent: AgentId, probe: Probe) {
  const name = AGENT_NAMES[agent];
  if (probe.state === "unsupported") return "Node.js 22 or newer with npm is needed. Install it and try again.";
  if (probe.state === "setup") return new NeedsSetup(probe.version ? `${name} ${probe.version} is too old.` : `${name} needs setting up.`);
}

// What the adapters send. Both use -32000 for signed out and -32003 for a used-up
// plan; other failed turns carry Claude's `errorKind` or Codex's `codexErrorInfo`.
type Failure = {
  code?: number; message?: string;
  data?: { errorKind?: string; codexErrorInfo?: string | Record<string, { httpStatusCode?: number | null }>; resetsAt?: string | number; rateLimit?: { resetsAt?: number }; message?: string; details?: string } | string;
};

const QUOTAS = ["usageLimitExceeded", "apiKeySpendLimitExceeded", "projectSpendLimitExceeded", "organizationSpendLimitExceeded"];
const LIMIT_TEXT = /usage[ _]?limit|quota exceeded|hit your (?:[\w-]+ ){0,3}limit/i;

function classify(failure: Failure): "signed-out" | "limit" | "busy" | "offline" | undefined {
  const data = typeof failure.data === "object" && failure.data ? failure.data : {};
  const info = data.codexErrorInfo;
  const kind = typeof info === "string" ? info : info && Object.keys(info)[0];
  const status = typeof info === "object" ? Object.values(info)[0]?.httpStatusCode : undefined;
  const all = `${failure.message ?? ""} ${typeof failure.data === "string" ? failure.data : JSON.stringify(failure.data ?? "")}`;
  if (failure.code === -32000 || data.errorKind === "authentication_failed" || kind === "unauthorized" || status === 401) return "signed-out";
  if (failure.code === -32003 || (kind && QUOTAS.includes(kind))) return "limit";
  // Claude also reports a used-up plan as `rate_limit` when it names no window.
  if (LIMIT_TEXT.test(all)) return "limit";
  if (data.errorKind === "rate_limit" || data.errorKind === "overloaded" || kind === "rateLimitExceeded" || kind === "serverOverloaded" || status === 429 || status === 529) return "busy";
  if (kind === "httpConnectionFailed" || kind === "responseStreamConnectionFailed" || kind === "responseStreamDisconnected") return "offline";
  if (/authentication|not logged in|please (run )?\/?log ?in|\b401\b|auth required/i.test(all)) return "signed-out";
  if (/overloaded|too many requests|\b429\b|\b529\b|rate[ _]?limit/i.test(all)) return "busy";
  if (/ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network|fetch failed|offline|stream disconnected|connection error/i.test(all)) return "offline";
}

/** When a used-up plan can be used again, in this computer's time. */
function resets(failure: Failure) {
  const data = typeof failure.data === "object" && failure.data ? failure.data : {};
  const value = data.resetsAt ?? data.rateLimit?.resetsAt;
  const date = new Date(typeof value === "number" ? value * 1000 : value ?? Number.NaN);
  if (Number.isNaN(date.getTime())) return " Try again after it resets.";
  const time = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (date.toDateString() === new Date().toDateString()) return ` It resets at ${time}.`;
  return ` It resets on ${date.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" })} at ${time}.`;
}

export function errorMessage(agent: AgentId, error: unknown) {
  const name = AGENT_NAMES[agent];
  if (error instanceof NeedsSetup) return error.text;
  if (error instanceof AgentExit) {
    const tail = error.stderr.trim().split("\n").slice(-3).join("\n");
    return `${name} stopped unexpectedly. Send your message again to restart it.${tail ? `\n\n${tail}` : ""}`;
  }
  // Our own words, such as a missing CLI, arrive as a string.
  if (typeof error === "string") return error;
  const failure = error as Failure;
  switch (classify(failure)) {
    case "signed-out": return `${name} is signed out.`;
    case "limit": return `${name} has reached its usage limit.${resets(failure)}`;
    case "busy": return `${name} is busy, try again in a moment.`;
    case "offline": return `Could not reach ${agent === "claude" ? "Anthropic" : "OpenAI"}. Check your connection and try again.`;
  }
  const data = typeof failure.data === "object" ? failure.data : undefined;
  const detail = data?.message || data?.details || failure.message || String(error);
  return `${name}: ${detail.split(" \u00b7 ").join(". ")}`;
}

const signedOut = (error: unknown) => !(error instanceof AgentExit) && typeof error === "object" && classify(error as Failure) === "signed-out";

const FORGOTTEN = (agent: AgentId) => `${AGENT_NAMES[agent]} no longer has this conversation. A new message starts without earlier memory.`;

async function start(agent: AgentId, current: number) {
  const probe = await runtime.probe(agent);
  const problem = probeProblem(agent, probe);
  if (problem) throw problem;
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
  if (model && !tour) keepModel(agent, model);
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
  return `<context>What the user is looking at now (use get_context to refresh): ${JSON.stringify(context()).replace(/</g, "\\u003c")}</context>`;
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
  if (tour && (!tour.sending || text !== tour.prompt || parts?.some(part => typeof part !== "string") || chat.state.messages.length ||
    host.context().moduleId !== tour.moduleId)) return;
  newTurn();
  const agent = shownAgent();
  if (tour) patch({ title: titleFrom(text), agent });
  else if (!meta) {
    meta = { id: crypto.randomUUID(), title: titleFrom(text), agent, createdAt: Date.now(), updatedAt: Date.now() };
    keepLast(meta.id);
    patch({ id: meta.id, title: meta.title, agent });
  }
  if (meta) meta.updatedAt = Date.now();
  if (parts) include(parts);
  push({ type: "user", text, ...parts?.some(part => typeof part !== "string") && { parts } });
  await answerTurn(agent, text, parts);
}

/** Sends the last message again, after a turn that failed without changing anything. */
export async function retry() {
  if (tour) return;
  const messages = chat.state.messages, last = messages[messages.length - 1];
  const at = lastAsked(messages);
  const asked = messages[at];
  if (chat.state.status !== "idle" || last?.type !== "error" || !last.retry || asked?.type !== "user") return;
  newTurn();
  change(() => messages.slice(0, at + 1));
  await answerTurn(shownAgent(), asked.text, asked.parts);
}

const lastAsked = (messages: Message[]) => messages.reduce((at, message, index) => message.type === "user" ? index : at, -1);

// A change may have happened even if its step then failed.
const changedSomething = () => chat.state.messages
  .slice(lastAsked(chat.state.messages))
  .some(message => message.type === "step" && message.kind !== "read");

/** What the error offers to do about it. */
const remedy = (error: unknown) => ({ ...signedOut(error) && { signedOut: true }, ...error instanceof NeedsSetup && { setup: true } });

const fail = (text: string, offer?: ReturnType<typeof remedy>) => push({ type: "error", text, ...!changedSomething() && { retry: true }, ...offer });

const report = (agent: AgentId, error: unknown) =>
  push({ type: "error", text: errorMessage(agent, error), ...remedy(error) });

/** Signs in from a signed-out error, then does what Try again does. */
export async function signInAgain(method?: SignInMethod) {
  const agent = shownAgent(), current = generation, last = chat.state.messages[chat.state.messages.length - 1];
  if (chat.state.status !== "idle" || last?.type !== "error" || !last.signedOut) return;
  if (!await startSignIn(agent, method)) return;
  // The chat moved on while the browser was open.
  if (current !== generation || chat.state.status !== "idle" || chat.state.messages[chat.state.messages.length - 1]?.id !== last.id) return;
  // Only a new process sees the sign-in.
  await closeSession();
  if (last.retry) await retry();
  else push({ type: "notice", text: `Signed in to ${AGENT_NAMES[agent]}.` });
}

async function answerTurn(agent: AgentId, text: string, parts?: Part[]) {
  const current = generation;
  forgetSignInFailure();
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
    if (reason === "refusal") fail(`${AGENT_NAMES[agent]} declined to answer that.`);
    else if (reason !== "cancelled" && chat.state.messages.length === replies) fail(`${AGENT_NAMES[agent]} returned no answer. Try again.`);
  } catch (error) {
    if (current === generation && !turn?.signal.aborted) {
      fail(errorMessage(agent, error), remedy(error));
      // A sign-in since then is only seen by a new process, which resumes the chat.
      if (signedOut(error)) void closeSession();
    }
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

/**
 * Set up, then straight on to signing in, then the message that was waiting.
 * Settings uses it too.
 */
export async function setUpAgent(agent: AgentId) {
  const current = generation, last = chat.state.messages[chat.state.messages.length - 1];
  const waiting = chat.state.status === "idle" && agent === shownAgent() && last?.type === "error" && last.setup ? last : undefined;
  if (!await startSetup(agent)) return;
  const account = await checkAccount(agent);
  const still = () => waiting && current === generation && chat.state.status === "idle"
    && chat.state.messages[chat.state.messages.length - 1]?.id === waiting.id;
  if (!still()) {
    if (account === "signed-out") await startSignIn(agent);
    return;
  }
  if (account === "signed-out") {
    change(messages => messages.map(message => message.id === waiting!.id
      ? { ...waiting!, text: `${AGENT_NAMES[agent]} is signed out.`, setup: undefined, signedOut: true } : message));
    await signInAgain();
  } else if (waiting!.retry) await retry();
  else change(messages => [...messages.slice(0, -1), { id: ++serial, type: "notice", text: `${AGENT_NAMES[agent]} is set up.` }]);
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
  if (tour) return;
  leave();
  keepLast(undefined);
  patch({ view: "chat" });
}

export function chooseAgent(agent: AgentId) {
  if (tour || agent === shownAgent()) return;
  newChat();
  setAgentSettings({ agent });
  patch({ model: cachedModel(agent) });
}

export async function chooseModel(value: string) {
  const agent = shownAgent(), model = chat.state.model;
  if (tour || !model) return;
  keepModel(agent, { ...model, current: value });
  patch({ model: { ...model, current: value } });
  if (chat.state.status !== "idle" && !session) return;
  try {
    if (session && sessionAgent === agent) await session.setModel(value);
    else await ensureSession();
  } catch (error) { report(agent, error); }
}

/** Starts the agent to learn its models, when none were seen yet. */
export async function loadModels() {
  if (tour) return;
  const agent = shownAgent();
  try { await ensureSession(); }
  catch (error) { if (chat.state.status === "idle") report(agent, error); }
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
export function restore() {
  return restoration ??= (async () => {
    let last: string | null = null;
    try { last = windowViewStorage().getItem(LAST); } catch { /* Start empty. */ }
    if (last && !chat.state.messages.length) await openChat(last);
  })();
}

/** A tour uses its own draft and read-only turn, outside saved chat history. */
export function beginTourChat(moduleId: string, prompt: string) {
  if (tour || chat.state.status !== "idle") return;
  void flush();
  const previous = { state: chat.state, meta, saved };
  endProcess();
  meta = undefined;
  saved = undefined;
  const demo = { moduleId, prompt, sending: false };
  tour = demo;
  chat.setState(() => ({ ...blank(), tour: true }));
  return {
    submit(click: () => void) {
      demo.sending = true;
      try { click(); }
      finally { demo.sending = false; }
    },
    close() {
      endProcess();
      tour = undefined;
      meta = previous.meta;
      saved = previous.saved;
      chat.setState(() => previous.state);
    },
  };
}

export async function showHistory() {
  if (tour) return;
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
  restoration = undefined;
}

agentSettings.subscribe(() => {
  if (!agentSettings.state.enabled) return shutDown();
  if (!chat.state.agent && chat.state.status === "idle") patch({ model: cachedModel(agentSettings.state.agent) });
});

export function setAgentHost(next: AgentHost) { host = next; }
export function setAgentRuntime(next: Runtime) { runtime = next; }
