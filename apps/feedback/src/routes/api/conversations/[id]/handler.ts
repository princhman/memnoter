import { json } from "$lib/server/request";
import { accountHandler } from "$lib/server/conversations/account-api";
import { conversationOf } from "$lib/server/conversations/api";
import { detail, summaries } from "$lib/server/conversations/shape";
import type { RequestHandler } from "$lib/server/request";

export const GET: RequestHandler = accountHandler("READ_LIMITER", async (event, reader) => {
  const [conversation, { read }] = await Promise.all([
    conversationOf(reader, event.params.id!),
    reader.store.list(reader.device),
  ]);
  const [{ title, unread }] = summaries([conversation], read);
  return json({ ...detail(conversation, "/api/conversations"), title, unread });
});
