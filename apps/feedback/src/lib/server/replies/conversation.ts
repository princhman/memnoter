// What a thread needs remembered between emails: the headers of the person's last
// answer and how many have arrived lately. No addresses and no text.
import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types";
import type { Threading } from "./mail.ts";

export interface Limit {
  hour: number;
  day: number;
  /** How long the count is kept after the last one. */
  keepMs: number;
}

export interface Conversations {
  /** False when there has been too much for this thread, or other key, lately. */
  admit(key: string, limit?: Limit): Promise<boolean>;
  remember(threadId: string, threading: Threading): Promise<void>;
  threading(threadId: string): Promise<Threading | null>;
}

const HOUR = 60 * 60_000;
const KEEP_MS = 180 * 24 * HOUR;
const ANSWERS: Limit = { hour: 10, day: 30, keepMs: KEEP_MS };

/** The times to keep, and whether one more fits. */
export function admitted(times: number[], limit: Limit, now = Date.now()) {
  const recent = times.filter((time) => now - time < 24 * HOUR);
  const ok = recent.length < limit.day && recent.filter((time) => now - time < HOUR).length < limit.hour;
  return { ok, times: ok ? [...recent, now] : recent };
}

// One object per thread, and one per count of new mail.
export class Conversation {
  constructor(private state: DurableObjectState) {}

  async fetch(request: Request): Promise<Response> {
    const { storage } = this.state;
    const path = new URL(request.url).pathname;
    if (path === "/threading" && request.method === "GET") {
      return Response.json((await storage.get<Threading>("threading")) ?? null);
    }
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    let ok = true;
    let keepMs = KEEP_MS;
    if (path === "/admit") {
      const limit = (await request.json()) as Limit;
      keepMs = limit.keepMs;
      const next = admitted((await storage.get<number[]>("times")) ?? [], limit);
      ok = next.ok;
      await storage.put("times", next.times);
    } else if (path === "/threading") {
      await storage.put("threading", (await request.json()) as Threading);
    } else return new Response("Not found", { status: 404 });
    await storage.setAlarm(Date.now() + keepMs);
    return Response.json({ ok });
  }

  async alarm() {
    await this.state.storage.deleteAll();
  }
}

export function storedConversations(namespace: DurableObjectNamespace): Conversations {
  const call = async <Result>(threadId: string, path: string, body?: unknown) => {
    const init = body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) };
    const response = await namespace.getByName(threadId).fetch(`https://conversation${path}`, init);
    if (!response.ok) throw new Error("Unable to reach the conversation store");
    return (await response.json()) as Result;
  };
  return {
    admit: async (key, limit = ANSWERS) => (await call<{ ok: boolean }>(key, "/admit", limit)).ok,
    remember: async (threadId, threading) => void (await call(threadId, "/threading", threading)),
    threading: (threadId) => call<Threading | null>(threadId, "/threading"),
  };
}

/** Node has no Durable Objects: local development keeps this in memory. */
export function memoryConversations(): Conversations {
  const times = new Map<string, number[]>();
  const headers = new Map<string, Threading>();
  return {
    admit: async (key, limit = ANSWERS) => {
      const next = admitted(times.get(key) ?? [], limit);
      times.set(key, next.times);
      return next.ok;
    },
    remember: async (threadId, threading) => void headers.set(threadId, threading),
    threading: async (threadId) => headers.get(threadId) ?? null,
  };
}
