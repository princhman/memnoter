import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { deviceOf, devicesFor } from "$lib/server/conversations/api";
import { conversationId } from "$lib/server/conversations/view";
import { MAX_FEEDBACK_BYTES, parseFeedback, saveFeedback } from "$lib/server/feedback";
import { errorResponse, readJson, RequestError } from "$lib/server/http";
import { rateLimit } from "$lib/server/rate-limit";
import { APP_CORS, preflight } from "$lib/server/cors";
import type { RequestHandler } from "$lib/server/request";

// Called by the desktop and mobile apps: no cookies, so any origin may post.
export const OPTIONS: RequestHandler = preflight;

export const POST: RequestHandler = async (event) => {
  try {
    await rateLimit(event, "FEEDBACK_LIMITER");
    const config = getConfig();
    // Without a configured team there is nowhere safe to put strangers' text.
    if (!config.teamKey) throw new RequestError(503, "Feedback is not set up on this server.");
    const feedback = parseFeedback(await readJson(event.request, MAX_FEEDBACK_BYTES));
    // A key links the message to this install, which can then read the answers.
    const store = devicesFor(event, config);
    const device = store && deviceOf(config, event.request);
    const thread = await saveFeedback(config, feedback, !!device);
    if (store && device && thread) await store.link(device, { id: conversationId(config, thread.threadId), ...thread });
    return json({ ok: true }, { status: 201, headers: APP_CORS });
  } catch (error) {
    return errorResponse(error, APP_CORS);
  }
};
