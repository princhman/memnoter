// Which conversations an install of the app may see, how far each was read, and
// the files waiting for a reply. It holds keyed hashes, conversation ids, times
// and, for a day, a waiting file's name and Linear address: no messages and no
// email addresses. Free of SvelteKit imports, for the Worker.
import type { DurableObjectNamespace, DurableObjectState } from "@cloudflare/workers-types";

export interface Linked {
  /** The id the app knows it by. */
  id: string;
  threadId: string;
  issueId: string;
}

/** A file that is in Linear and waiting for the reply it belongs to. */
export interface Uploaded {
  name: string;
  type: string;
  url: string;
}

export type Reservation = "ok" | "done" | "busy" | "full";

/** `device` is an install, or an address that signed in on the board. Only ever a hash. */
export interface DeviceStore {
  /** Adds a conversation, unless another install already has it. */
  link(device: string, conversation: Linked): Promise<void>;
  list(device: string): Promise<{ conversations: Linked[]; read: Record<string, string> }>;
  markRead(device: string, id: string, at: string): Promise<void>;
  /** Makes room for a file about to be uploaded. "done" means it already was. */
  reserve(conversation: string, device: string, file: { id: string; size: number }, holder: string): Promise<Reservation>;
  renew(conversation: string, device: string, id: string, holder: string): Promise<void>;
  finish(conversation: string, device: string, id: string, holder: string, file: Uploaded): Promise<void>;
  /** For an upload that failed: it counts for nothing. */
  release(conversation: string, device: string, id: string, holder: string): Promise<void>;
  /** Gives these files to one reply. Null when any is not theirs, not there or already another's. */
  take(conversation: string, device: string, ids: string[], reply: string): Promise<Uploaded[] | null>;
  /** The reply could not be filed, so its files can go with another. */
  giveBack(conversation: string, device: string, reply: string): Promise<void>;
}

const DAY = 24 * 60 * 60_000;
/** Forgotten this long after it was last used. */
export const KEEP_MS = 365 * DAY;
/** A file waits this long for its reply, and counts against the limits this long. */
export const UPLOAD_MS = DAY;
/** An upload that stops sending is given up after this. */
const LEASE_MS = 60_000;
const MOST = 100;
// So that it cannot be used as free storage. Both are for one day.
export const CONVERSATION_LIMIT = { files: 20, bytes: 200 * 1024 * 1024 };
export const DEVICE_LIMIT = { files: 30, bytes: 300 * 1024 * 1024 };

interface Waiting {
  size: number;
  at: number;
  holder?: string;
  until?: number;
  file?: Uploaded;
  reply?: string;
}

type Spent = Record<string, { size: number; at: number }>;

/** The newest last, and no more than one install needs. */
const added = (all: Linked[], next: Linked) => [...all.filter((entry) => entry.id !== next.id), next].slice(-MOST);
const later = (a: string | undefined, b: string) => (a && a > b ? a : b);
const fresh = <Value extends { at: number }>(all: Record<string, Value> | undefined) =>
  Object.fromEntries(Object.entries(all ?? {}).filter(([, value]) => value.at > Date.now() - UPLOAD_MS));
const fits = (all: { size: number }[], size: number, limit: typeof CONVERSATION_LIMIT) =>
  all.length < limit.files && all.reduce((sum, value) => sum + value.size, size) <= limit.bytes;

interface Call {
  device: string;
  conversation: Linked;
  id: string;
  ids: string[];
  at: string;
  key: string;
  size: number;
  holder: string;
  file: Uploaded;
  reply: string;
}

// One object per install, holding its list, and one per conversation, holding
// whose it is and the files waiting there.
export class Inbox {
  constructor(private state: DurableObjectState) {}

  /** Puts off forgetting it, at most once a day. */
  private async keep() {
    const until = await this.state.storage.get<number>("keepUntil");
    if (!until || until < Date.now() + KEEP_MS - DAY) await this.state.storage.put("keepUntil", Date.now() + KEEP_MS);
    await this.schedule();
  }

  /** The alarm is for whichever goes first: a waiting file or everything. */
  private async schedule() {
    const { storage } = this.state;
    let until = await storage.get<number>("keepUntil");
    if (!until) {
      // An object from before files has only its alarm to say when.
      until = (await storage.getAlarm()) ?? Date.now() + KEEP_MS;
      await storage.put("keepUntil", until);
    }
    const waiting = Object.values({ ...(await storage.get<Spent>("uploads")), ...(await storage.get<Spent>("spent")) });
    await storage.setAlarm(Math.min(until, ...waiting.map((value) => value.at + UPLOAD_MS)));
  }

  async fetch(request: Request): Promise<Response> {
    const { storage } = this.state;
    const path = new URL(request.url).pathname;
    if (path === "/list") {
      const conversations = (await storage.get<Linked[]>("conversations")) ?? [];
      const read = (await storage.get<Record<string, string>>("read")) ?? {};
      if (conversations.length) await this.keep();
      return Response.json({ conversations, read });
    }
    if (request.method !== "POST") return new Response("Not found", { status: 404 });
    const body = (await request.json()) as Call;
    if (path === "/claim") {
      const owner = (await storage.get<string>("owner")) ?? body.device;
      await storage.put("owner", owner);
      await this.keep();
      return Response.json({ ok: owner === body.device });
    }
    if (path === "/link") {
      await storage.put("conversations", added((await storage.get<Linked[]>("conversations")) ?? [], body.conversation));
      await this.keep();
    } else if (path === "/read") {
      const read = (await storage.get<Record<string, string>>("read")) ?? {};
      read[body.id] = later(read[body.id], body.at);
      await storage.put("read", read);
      await this.keep();
    } else if (path === "/spend" || path === "/refund") {
      const spent = fresh(await storage.get<Spent>("spent"));
      if (path === "/refund") delete spent[body.key];
      else if (!spent[body.key]) {
        if (!fits(Object.values(spent), body.size, DEVICE_LIMIT)) return Response.json({ ok: false });
        spent[body.key] = { size: body.size, at: Date.now() };
      }
      await storage.put("spent", spent);
      await this.schedule();
    } else return this.files(path, body);
    return Response.json({ ok: true });
  }

  private async files(path: string, body: Call) {
    const { storage } = this.state;
    const uploads = fresh(await storage.get<Record<string, Waiting>>("uploads"));
    // Keyed by both, so no one can reach a file another put there.
    const key = `${body.device}:${body.id}`;
    const save = async (result: object) => {
      await storage.put("uploads", uploads);
      await this.schedule();
      return Response.json(result);
    };
    const current = uploads[key];
    const held = current?.holder === body.holder;

    if (path === "/reserve") {
      if (current?.file) return Response.json({ result: "done" });
      if (current && !held && current.until! > Date.now()) return Response.json({ result: "busy" });
      if (!current && !fits(Object.values(uploads), body.size, CONVERSATION_LIMIT)) return Response.json({ result: "full" });
      uploads[key] = { size: body.size, at: Date.now(), holder: body.holder, until: Date.now() + LEASE_MS };
      return save({ result: "ok" });
    }
    if (path === "/renew" || path === "/finish" || path === "/release") {
      if (!held) return Response.json({ ok: false });
      if (path === "/renew") current.until = Date.now() + LEASE_MS;
      else if (path === "/finish") uploads[key] = { size: current.size, at: current.at, file: body.file };
      else delete uploads[key];
      return save({ ok: true });
    }
    if (path === "/take") {
      const taken = body.ids.map((id) => uploads[`${body.device}:${id}`]);
      if (!taken.every((entry) => entry?.file && (!entry.reply || entry.reply === body.reply))) {
        return Response.json({ files: null });
      }
      for (const entry of taken) entry.reply = body.reply;
      return save({ files: taken.map((entry) => entry.file) });
    }
    if (path === "/give-back") {
      for (const entry of Object.values(uploads)) if (entry.reply === body.reply) delete entry.reply;
      return save({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  }

  async alarm() {
    const { storage } = this.state;
    const until = await storage.get<number>("keepUntil");
    if (!until || until <= Date.now()) return storage.deleteAll();
    await storage.put("uploads", fresh(await storage.get<Record<string, Waiting>>("uploads")));
    await storage.put("spent", fresh(await storage.get<Spent>("spent")));
    await this.schedule();
  }
}

export function storedDevices(namespace: DurableObjectNamespace): DeviceStore {
  const call = async <Result>(name: string, path: string, body?: object) => {
    const init = body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) };
    const response = await namespace.getByName(name).fetch(`https://inbox${path}`, init);
    if (!response.ok) throw new Error("Unable to reach the inbox store");
    return (await response.json()) as Result;
  };
  const at = (id: string) => `conversation:${id}`;
  return {
    link: async (device, conversation) => {
      const claimed = await call<{ ok: boolean }>(at(conversation.id), "/claim", { device });
      if (claimed.ok) await call(`device:${device}`, "/link", { conversation });
    },
    list: (device) => call(`device:${device}`, "/list"),
    markRead: async (device, id, time) => void (await call(`device:${device}`, "/read", { id, at: time })),
    reserve: async (conversation, device, { id, size }, holder) => {
      const { result } = await call<{ result: Reservation }>(at(conversation), "/reserve", { device, id, size, holder });
      if (result !== "ok") return result;
      // The day's allowance of this install or address, over all its conversations.
      const spent = await call<{ ok: boolean }>(`device:${device}`, "/spend", { key: `${conversation}:${id}`, size });
      if (spent.ok) return "ok";
      await call(at(conversation), "/release", { device, id, holder });
      return "full";
    },
    renew: async (conversation, device, id, holder) => void (await call(at(conversation), "/renew", { device, id, holder })),
    finish: async (conversation, device, id, holder, file) =>
      void (await call(at(conversation), "/finish", { device, id, holder, file })),
    release: async (conversation, device, id, holder) => {
      const { ok } = await call<{ ok: boolean }>(at(conversation), "/release", { device, id, holder });
      if (ok) await call(`device:${device}`, "/refund", { key: `${conversation}:${id}` });
    },
    take: async (conversation, device, ids, reply) =>
      (await call<{ files: Uploaded[] | null }>(at(conversation), "/take", { device, ids, reply })).files,
    giveBack: async (conversation, device, reply) => void (await call(at(conversation), "/give-back", { device, reply })),
  };
}

/** What a Durable Object keeps its values in, for Node, which has none. */
export function memoryState() {
  const values = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    get: async (key: string) => structuredClone(values.get(key)),
    put: async (key: string, value: unknown) => void values.set(key, structuredClone(value)),
    deleteAll: async () => values.clear(),
    getAlarm: async () => alarm,
    setAlarm: async (time: number) => void (alarm = time),
  };
  return { storage } as unknown as DurableObjectState;
}

/** Local development keeps this in memory, in the same objects the Worker uses. */
export function memoryDevices(): DeviceStore {
  const objects = new Map<string, { inbox: Inbox; last: Promise<unknown> }>();
  return storedDevices({
    getByName: (name: string) => {
      const object = objects.get(name) ?? { inbox: new Inbox(memoryState()), last: Promise.resolve() };
      objects.set(name, object);
      return {
        fetch: (url: string, init?: RequestInit) => {
          // One at a time, as a Durable Object takes them.
          const next = object.last.then(() => object.inbox.fetch(new Request(url, init)));
          object.last = next.catch(() => {});
          return next;
        },
      };
    },
  } as unknown as DurableObjectNamespace);
}
