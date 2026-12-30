import { json } from "$lib/server/request";
import { answerLimits, conversationOf, handler } from "$lib/server/conversations/api";
import { preflight } from "$lib/server/cors";
import { sendAnswer } from "$lib/server/conversations/reply";
import { APP_ANSWER } from "$lib/server/conversations/view";
import { readJson } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const OPTIONS: RequestHandler = preflight;

export const POST: RequestHandler = handler("WRITE_LIMITER", async (event, reader) => {
  const body = await readJson(event.request, 64 * 1024);
  const conversation = await conversationOf(reader, event.params.id!);
  const from = { conversation, device: reader.device, opening: APP_ANSWER };
  await sendAnswer(reader, from, body, (threadId) => answerLimits(event).admit(threadId));
  return json({ ok: true }, { status: 201 });
});
