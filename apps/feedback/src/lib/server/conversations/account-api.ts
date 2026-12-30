// The board's side of conversations: someone signed in with a code sees every
// one for that address. The sealed session cookie is all that says who it is, so
// these paths send no CORS headers and are apart from the app's, which have them
// open and take a key.
import type { RequestEvent } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import type { Config } from "$lib/server/config";
import { errorResponse, notConnected, RequestError, requireSameOrigin } from "$lib/server/http";
import { hmac } from "$lib/server/identity";
import { getLinear } from "$lib/server/linear/client";
import { rateLimit } from "$lib/server/rate-limit";
import { isDeliverable } from "$lib/server/replies/thread";
import { readSession } from "$lib/server/session";
import { devicesFor } from "./api";
import { drain } from "./upload";
import { accountThreads } from "./view";

export const hasConversations = (config: Config) => config.authMode === "email" && config.replies;

async function reader(event: RequestEvent) {
  const config = getConfig();
  if (!hasConversations(config)) throw new RequestError(404, "Conversations are not used here.");
  const session = readSession(config, event.cookies);
  if (session?.kind !== "email") throw new RequestError(401, "Sign in first.");
  const store = devicesFor(event, config);
  if (!store) throw new RequestError(503, "Conversations are not set up on this server.");
  const linear = await getLinear();
  if (!linear) throw notConnected();
  const threads = isDeliverable(session.email) ? await accountThreads(linear, config, session.email) : [];
  // What has been read and what waits to be sent are kept by a hash of the address.
  const device = `account:${hmac(config.identitySecret, "account", session.email)}`;
  return { config, linear, store, device, linked: new Map(threads.map((entry) => [entry.id, entry])) };
}

export type AccountReader = Awaited<ReturnType<typeof reader>>;

export function accountHandler(limit: "READ_LIMITER" | "WRITE_LIMITER", run: (event: RequestEvent, reader: AccountReader) => Promise<Response>) {
  return async (event: RequestEvent) => {
    try {
      if (event.request.method !== "GET") requireSameOrigin(event);
      await rateLimit(event, limit);
      const response = await run(event, await reader(event));
      if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", "no-store");
      return response;
    } catch (error) {
      await drain(getConfig(), event.request);
      return errorResponse(error);
    }
  };
}
