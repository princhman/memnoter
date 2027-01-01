import { json } from "$lib/server/request";
import { accountHandler } from "$lib/server/conversations/account-api";
import { answerLimits, conversationOf } from "$lib/server/conversations/api";
import { sendAnswer } from "$lib/server/conversations/reply";
import { BOARD_ANSWER } from "$lib/server/conversations/view";
import { readJson } from "$lib/server/http";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = accountHandler("WRITE_LIMITER", async (event, reader) => {
  const body = await readJson(event.request, 64 * 1024);
  const conversation = await conversationOf(reader, event.params.id!);
  const from = { conversation, device: reader.device, opening: BOARD_ANSWER };
  await sendAnswer(reader, from, body, (threadId) => answerLimits(event).admit(threadId));
  return json({ ok: true }, { status: 201 });
});
