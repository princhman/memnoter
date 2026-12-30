import { json } from "$lib/server/request";
import { accountHandler } from "$lib/server/conversations/account-api";
import { conversationOf } from "$lib/server/conversations/api";
import { markRead } from "$lib/server/conversations/shape";
import { readJson } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = accountHandler("WRITE_LIMITER", async (event, reader) => {
  const { at } = await readJson(event.request);
  await markRead(reader.store, reader.device, await conversationOf(reader, event.params.id!), at);
  return json({ ok: true });
});
