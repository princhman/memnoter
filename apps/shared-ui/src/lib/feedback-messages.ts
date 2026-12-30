// "Conversations": what this device sent and the answers to it. The feedback
// server knows the device by a random key that is kept here and nowhere else:
// not in synced data, logs or anything shown.
import { Store } from "@tanstack/react-store";

export const feedbackEndpoint = import.meta.env.VITE_FEEDBACK_URL || "https://feedback.memnoter.com/api/feedback";
const messagesEndpoint = new URL("messages", feedbackEndpoint).href;

export type Status = "received" | "answered" | "done";
export type Summary = { id: string; title: string; status: Status; unread: boolean; updatedAt: string };
export type Attachment = { name: string; type: string; url: string };
export type Entry = { id: string; from: "you" | "team"; author: string; text: string; at: string; files: Attachment[] };
export type Conversation = { id: string; status: Status; entries: Entry[] };
export type Loaded<T> = { data?: T; loading?: boolean; error?: string };
type ReplyFile = { id: string; file: File };
export type Reply = { text: string; files?: ReplyFile[]; attempt?: { id: string; text: string; files?: string[] }; sending?: boolean; error?: string };

export const replyLimit = 5000;

const keyKey = "memnoter:feedback-key";
const sentKey = "memnoter:feedback-sent";
const unreadKey = "memnoter:feedback-unread";

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // It lasts as long as the app runs.
  }
}

export const feedbackMessages = new Store({
  /** A message has left this device, so there is something to show. */
  sent: stored(sentKey) === "1",
  /** An answer has not been opened. */
  unread: stored(unreadKey) === "1",
  list: {} as Loaded<Summary[]>,
  conversations: {} as Record<string, Loaded<Conversation> | undefined>,
  // In memory only, as the draft of a new message is.
  replies: {} as Record<string, Reply | undefined>,
});

let unstoredKey: string | undefined;

/** The header that says which device this is. The key is made the first time. */
export function deviceAuthorization() {
  let key = stored(keyKey) || unstoredKey || "";
  if (!key) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
    unstoredKey = key;
    store(keyKey, key);
  }
  return { Authorization: `Bearer ${key}` };
}

export function markSent() {
  store(sentKey, "1");
  feedbackMessages.setState(state => ({ ...state, sent: true }));
}

const failed = "Something went wrong. Try again later.";
const reason = (error: unknown) => error instanceof Error ? error.message : failed;

/** Rejects with a sentence that can be shown. */
async function request(url: string, body?: unknown, timeout = 20_000) {
  let response: Response;
  try {
    const upload = body instanceof File;
    response = await fetch(url, {
      method: upload ? "PUT" : body === undefined ? "GET" : "POST",
      credentials: "omit",
      headers: { ...deviceAuthorization(), ...(upload || body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: upload ? body : body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch {
    throw new Error(navigator.onLine ? "Could not connect. Check your connection." : "You are offline.");
  }
  if (response.ok) return response;
  const answer = await response.json().catch(() => null) as { error?: unknown } | null;
  throw new Error(typeof answer?.error === "string" && answer.error ? answer.error : failed);
}

// Anything that is not the expected JSON, such as a sign-in page on public Wi-Fi, reads as null.
const json = async (url: string, body?: unknown) => (await request(url, body)).json().catch(() => null);

function setList(list: Summary[]) {
  const unread = list.some(message => message.unread);
  store(unreadKey, unread ? "1" : "0");
  feedbackMessages.setState(state => ({ ...state, unread, list: { data: list } }));
}

const checkInterval = 5 * 60_000;
let checked = -Infinity;
let loadingList: Promise<void> | undefined;

export function loadMessages() {
  return loadingList ??= (async () => {
    checked = Date.now();
    feedbackMessages.setState(state => ({ ...state, list: { ...state.list, loading: true } }));
    try {
      const answer = await json(messagesEndpoint);
      if (!Array.isArray(answer?.messages)) throw new Error(failed);
      setList([...answer.messages as Summary[]].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
    } catch (error) {
      feedbackMessages.setState(state => ({ ...state, list: { data: state.list.data, error: reason(error) } }));
    }
  })().finally(() => { loadingList = undefined; });
}

function checkForAnswers() {
  if (feedbackMessages.state.sent && Date.now() - checked >= checkInterval) void loadMessages();
}

/** Looks for answers now and whenever the window regains focus, never on a timer. */
export function watchForAnswers() {
  // Another window may have sent a message or read an answer.
  const follow = (event: StorageEvent) => {
    if (event.key !== sentKey && event.key !== unreadKey) return;
    feedbackMessages.setState(state => ({ ...state, sent: stored(sentKey) === "1", unread: stored(unreadKey) === "1" }));
  };
  window.addEventListener("storage", follow);
  window.addEventListener("focus", checkForAnswers);
  checkForAnswers();
  return () => {
    window.removeEventListener("storage", follow);
    window.removeEventListener("focus", checkForAnswers);
  };
}

const conversationUrl = (id: string) => `${messagesEndpoint}/${encodeURIComponent(id)}`;

function setConversation(id: string, conversation: Loaded<Conversation>) {
  feedbackMessages.setState(state => ({ ...state, conversations: { ...state.conversations, [id]: conversation } }));
}

// An answer to an older request must not undo a newer one.
const requested = new Map<string, number>();

function markRead(id: string, conversation: Conversation) {
  const list = feedbackMessages.state.list.data;
  const last = conversation.entries[conversation.entries.length - 1];
  if (!last || !list?.some(message => message.id === id && message.unread)) return;
  setList(list.map(message => message.id === id ? { ...message, unread: false } : message));
  // If this is lost, the next check shows the dot again.
  request(`${conversationUrl(id)}/read`, { at: last.at }).catch(() => {});
}

/** Fetches a conversation that is on screen, which makes its answers read. */
export async function loadConversation(id: string) {
  const turn = (requested.get(id) ?? 0) + 1;
  requested.set(id, turn);
  setConversation(id, { data: feedbackMessages.state.conversations[id]?.data, loading: true });
  try {
    const answer = await json(conversationUrl(id));
    if (!Array.isArray(answer?.entries)) throw new Error(failed);
    if (requested.get(id) !== turn) return;
    const conversation = answer as Conversation;
    setConversation(id, { data: conversation });
    markRead(id, conversation);
  } catch (error) {
    if (requested.get(id) !== turn) return;
    setConversation(id, { data: feedbackMessages.state.conversations[id]?.data, error: reason(error) });
  }
}

function setReply(id: string, reply: Reply | undefined) {
  feedbackMessages.setState(state => ({ ...state, replies: { ...state.replies, [id]: reply } }));
}

export function editReply(id: string, text: string) {
  setReply(id, { ...feedbackMessages.state.replies[id], text });
}

export function attachReplyFiles(id: string, selected: File[]) {
  const reply = feedbackMessages.state.replies[id] ?? { text: "" };
  if (reply.sending || !selected.length) return;
  const files = reply.files ?? [];
  if (files.length + selected.length > 5) {
    setReply(id, { ...reply, error: "Attach up to five files per reply." });
    return;
  }
  setReply(id, { ...reply, error: undefined, attempt: undefined,
    files: [...files, ...selected.map(file => ({ file, id: crypto.randomUUID() }))] });
}

export function removeReplyFile(id: string, fileId: string) {
  const reply = feedbackMessages.state.replies[id];
  if (!reply || reply.sending) return;
  setReply(id, { ...reply, error: undefined, attempt: undefined, files: reply.files?.filter(item => item.id !== fileId) });
}

export async function sendReply(id: string) {
  const reply = feedbackMessages.state.replies[id];
  const text = reply?.text.trim() ?? "";
  if (!reply || (!text && !reply.files?.length) || reply.sending) return;
  if (text.length > replyLimit) {
    setReply(id, { ...reply, error: `Shorten the reply to ${replyLimit.toLocaleString("en-US")} characters. It has ${text.length.toLocaleString("en-US")}.` });
    return;
  }
  // An unchanged retry keeps its id. A changed reply takes a new one, so the
  // change cannot be dropped as a repeat.
  const files = reply.files?.map(item => item.id);
  const attempt = reply.attempt?.text === text ? reply.attempt : { id: crypto.randomUUID(), text, files: files?.length ? files : undefined };
  setReply(id, { ...reply, attempt, error: undefined, sending: true });
  try {
    for (const item of reply.files ?? []) {
      const url = new URL(`${conversationUrl(id)}/files/${item.id}`);
      url.searchParams.set("name", item.file.name);
      const uploaded = await request(url.href, item.file, 120_000);
      if ((await uploaded.json().catch(() => null))?.ok !== true) throw new Error(failed);
    }
    const answer = await json(`${conversationUrl(id)}/replies`, attempt);
    if (answer?.ok !== true) throw new Error(failed);
  } catch (error) {
    setReply(id, { ...reply, attempt, sending: false, error: reason(error) });
    return;
  }
  setReply(id, undefined);
  // Shown at once. The server's copy replaces it when it arrives.
  const conversation = feedbackMessages.state.conversations[id]?.data;
  if (conversation && !files?.length) {
    const entry: Entry = { id: attempt.id, from: "you", author: "", text, at: new Date().toISOString(), files: [] };
    setConversation(id, { data: { ...conversation, entries: [...conversation.entries, entry] } });
  }
  void loadConversation(id);
}

/** A file of a conversation. The server wants the key for it too. */
export async function fetchFile(file: Attachment) {
  const url = new URL(file.url, feedbackEndpoint);
  // The key goes to the feedback server alone, whatever the address says.
  if (url.origin !== new URL(feedbackEndpoint).origin) throw new Error(failed);
  return (await request(url.href, undefined, 120_000)).blob();
}
