import { json } from "$lib/server/request";
import { conversationOf, handler } from "$lib/server/conversations/api";
import { markRead } from "$lib/server/conversations/shape";
import { preflight } from "$lib/server/cors";
import { readJson } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const OPTIONS: RequestHandler = preflight;

export const POST: RequestHandler = handler("WRITE_LIMITER", async (event, reader) => {
  const { at } = await readJson(event.request);
  await markRead(reader.store, reader.device, await conversationOf(reader, event.params.id!), at);
  return json({ ok: true });
});
