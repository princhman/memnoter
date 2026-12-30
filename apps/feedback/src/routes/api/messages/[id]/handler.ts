import { json } from "$lib/server/request";
import { conversationOf, handler } from "$lib/server/conversations/api";
import { detail } from "$lib/server/conversations/shape";
import { preflight } from "$lib/server/cors";
import type { RequestHandler } from "$lib/server/request";

export const OPTIONS: RequestHandler = preflight;

export const GET: RequestHandler = handler("READ_LIMITER", async (event, reader) =>
  json(detail(await conversationOf(reader, event.params.id!), "/api/messages")),
);
