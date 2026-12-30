import { json } from "@sveltejs/kit";
import { handler } from "$lib/server/conversations/api";
import { summaries } from "$lib/server/conversations/shape";
import { readConversations } from "$lib/server/conversations/view";
import { preflight } from "$lib/server/cors";
import type { RequestHandler } from "./$types";

export const OPTIONS: RequestHandler = preflight;

export const GET: RequestHandler = handler("READ_LIMITER", async (_, { linear, config, linked, read }) => {
  const conversations = await readConversations(linear, config, [...linked.values()]);
  return json({ messages: summaries(conversations, read).slice(0, 50) });
});
