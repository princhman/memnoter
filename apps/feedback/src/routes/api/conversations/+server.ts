import { json } from "@sveltejs/kit";
import { accountHandler } from "$lib/server/conversations/account-api";
import { summaries } from "$lib/server/conversations/shape";
import { readConversations } from "$lib/server/conversations/view";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = accountHandler("READ_LIMITER", async (_, { linear, config, store, device, linked }) => {
  const [conversations, { read }] = await Promise.all([readConversations(linear, config, [...linked.values()]), store.list(device)]);
  return json({ conversations: summaries(conversations, read) });
});
