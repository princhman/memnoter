import { json } from "$lib/server/request";
import { accountHandler } from "$lib/server/conversations/account-api";
import { detail, summaries } from "$lib/server/conversations/shape";
import { readConversations } from "$lib/server/conversations/view";
import type { RequestHandler } from "$lib/server/request";

export const GET: RequestHandler = accountHandler("READ_LIMITER", async (_, { linear, config, store, device, linked }) => {
  const [conversations, { read }] = await Promise.all([readConversations(linear, config, [...linked.values()]), store.list(device)]);
  const shown = summaries(conversations, read);
  // They were all read to list them, so they are sent whole and open at once.
  const threads = conversations.map((conversation, index) => {
    const { title, unread } = shown[index];
    return { ...detail(conversation, "/api/conversations"), title, unread };
  });
  return json({ conversations: shown, threads });
});
