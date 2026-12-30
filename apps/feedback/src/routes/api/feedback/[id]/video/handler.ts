import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { APP_CORS, preflight } from "$lib/server/cors";
import { errorResponse, RequestError } from "$lib/server/http";
import { rateLimit } from "$lib/server/rate-limit";
import { saveVideo } from "$lib/server/video";
import type { RequestHandler } from "$lib/server/request";

export const OPTIONS: RequestHandler = preflight;

// The raw bytes of a screen recording for feedback already sent. No cookies.
export const PUT: RequestHandler = async (event) => {
  try {
    await rateLimit(event, "VIDEO_LIMITER");
    const config = getConfig();
    if (!config.teamKey) throw new RequestError(503, "Feedback is not set up on this server.");
    await saveVideo(config, event.params.id, event.request);
    // Never the asset or the issue: the sender has no account here.
    return json({ ok: true }, { status: 201, headers: APP_CORS });
  } catch (error) {
    return errorResponse(error, APP_CORS);
  }
};
