// What the message routes share. The app has no account here: an install proves it
// is itself with a key it made, and only ever sees what was sent with that key.
import type { RequestEvent } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { APP_CORS } from "$lib/server/cors";
import { errorResponse, notConnected, RequestError } from "$lib/server/http";
import { hmac } from "$lib/server/identity";
import { getLinear } from "$lib/server/linear/client";
import { rateLimit } from "$lib/server/rate-limit";
import { storedConversations } from "$lib/server/replies/conversation";
import { localConversations, localWorkspace } from "$lib/server/replies/queue";
import { workerWorkspace } from "$lib/server/replies/worker";
import type { Config } from "$lib/server/config";
import { verifiedEmail } from "./account";
import { drain } from "./upload";
import { memoryDevices, storedDevices, type DeviceStore, type Linked } from "./store";
import { accountThreads, readConversations } from "./view";

const KEY = /^Bearer ([A-Za-z0-9_-]{43})$/;
const local = memoryDevices();

const worker = (event: RequestEvent) => (event.platform && "env" in event.platform ? event.platform.env : null);

/** Where installs are remembered, or null when this server does not show messages. */
export function devicesFor(event: RequestEvent, config: Config): DeviceStore | null {
  if (!config.replies) return null;
  const env = worker(event);
  if (!env) return local;
  return env.INBOX ? storedDevices(env.INBOX) : null;
}

/** The install behind a request, by a hash of its key. Null when it sent none. */
export function deviceOf(config: Config, request: Request) {
  const header = request.headers.get("Authorization");
  if (header === null) return null;
  const key = KEY.exec(header)?.[1];
  if (!key) throw new RequestError(401, "The app’s key could not be read.");
  return hmac(config.identitySecret, "device-key", key);
}

export const answerLimits = (event: RequestEvent) => {
  const env = worker(event);
  if (!env) return localConversations;
  if (!env.CONVERSATIONS) throw new Error("Missing Cloudflare CONVERSATIONS binding");
  return storedConversations(env.CONVERSATIONS);
};

export async function fetchUploadFor(event: RequestEvent, config: Config) {
  const env = worker(event);
  const workspace = env ? await workerWorkspace(env, config) : await localWorkspace(config);
  if (!workspace) throw notConnected();
  return workspace.fetchUpload;
}

/** Who is asking, and every conversation that is theirs to read. */
async function reader(event: RequestEvent) {
  const config = getConfig();
  const store = devicesFor(event, config);
  if (!store) throw new RequestError(503, "Messages are not set up on this server.");
  const device = deviceOf(config, event.request);
  if (!device) throw new RequestError(401, "Send the app’s key.");
  const assertion = event.request.headers.get("X-Memnoter-Account");
  let email: string | null = null;
  if (config.accountKey && assertion !== null) {
    email = await verifiedEmail(config, assertion);
    if (!email) throw new RequestError(401, "Sign in to Memnoter again.");
  }
  const linear = await getLinear();
  if (!linear) throw notConnected();
  const { conversations, read } = await store.list(device);
  const linked = new Map<string, Linked>(conversations.map((entry) => [entry.id, entry]));
  if (email) for (const entry of await accountThreads(linear, config, email)) linked.set(entry.id, entry);
  return { config, linear, store, device, read, linked };
}

export type Reader = Awaited<ReturnType<typeof reader>>;

const missing = () => new RequestError(404, "That conversation is not there.");

/** One conversation of theirs. Anyone else's is as absent as one that never was. */
export async function conversationOf({ linear, config, linked }: Pick<Reader, "linear" | "config" | "linked">, id: string) {
  const entry = linked.get(id);
  const [conversation] = entry ? await readConversations(linear, config, [entry]) : [];
  if (!conversation) throw missing();
  return conversation;
}

/** Wraps a handler with the limit, the reader and the CORS headers every answer carries. */
export function handler(limit: "READ_LIMITER" | "WRITE_LIMITER", run: (event: RequestEvent, reader: Reader) => Promise<Response>) {
  return async (event: RequestEvent) => {
    try {
      await rateLimit(event, limit);
      const response = await run(event, await reader(event));
      for (const [name, value] of Object.entries(APP_CORS)) response.headers.set(name, value);
      if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      await drain(getConfig(), event.request);
      return errorResponse(error, APP_CORS);
    }
  };
}
