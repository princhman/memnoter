// Past chats, kept on this device only. Chats are saved through the runtime,
// one file each, so the list never has to read a transcript.
import type { Message } from "./chat.ts";
import type { AgentId } from "./settings.ts";
import type { Runtime } from "./session.ts";

export type ChatMeta = {
  id: string;
  title: string;
  agent: AgentId;
  /** The agent's own session, to continue with its memory. */
  sessionId?: string;
  createdAt: number;
  updatedAt: number;
};

// Keeps a very long chat quick to open and save.
const MAX_MESSAGES = 1500;

export function titleFrom(message: string) {
  const line = message.trim().split("\n")[0];
  // The list and the title line shorten it to the space they have.
  return line.length > 200 ? `${line.slice(0, 200).trimEnd()}…` : line;
}

export async function listChats(chats: Runtime["chats"]) {
  const found: ChatMeta[] = [];
  for (const line of await chats.list()) {
    try {
      const meta = JSON.parse(line) as ChatMeta;
      if (meta.id && meta.agent) found.push(meta);
    } catch { /* A damaged chat is left out. */ }
  }
  return found.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function readChat(chats: Runtime["chats"], id: string) {
  const body = await chats.read(id);
  if (body === null) return null;
  const { meta, messages } = JSON.parse(body) as { meta: ChatMeta; messages: Message[] };
  // Nothing is waiting or working any more.
  return {
    meta,
    messages: messages.map((message): Message =>
      message.type === "approval" && message.state === "pending" ? { ...message, state: "denied" }
      : message.type === "step" && message.state === "running" ? { ...message, state: "failed", failed: "Interrupted" }
      : message),
  };
}

export function writeChat(chats: Runtime["chats"], meta: ChatMeta, messages: Message[]) {
  return chats.write(meta.id, JSON.stringify(meta), JSON.stringify({ meta, messages: messages.slice(-MAX_MESSAGES) }));
}

export function dayGroup(time: number, now = Date.now()) {
  const day = (value: number) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(time)) / 86_400_000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : "Earlier";
}
