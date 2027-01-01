import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { sendCode } from "$lib/server/auth/email";
import { errorResponse, readJson, RequestError, requireSameOrigin } from "$lib/server/http";
import { normalizeEmail } from "$lib/server/identity";
import { rateLimit } from "$lib/server/rate-limit";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = async (event) => {
  try {
    requireSameOrigin(event);
    await rateLimit(event, "AUTH_LIMITER");
    const config = getConfig();
    if (config.authMode !== "email") throw new RequestError(404, "Email sign-in is not used here.");
    const email = normalizeEmail((await readJson(event.request)).email);
    if (!email) throw new RequestError(400, "Enter a valid email address.");
    return json(await sendCode(config, event.platform, email));
  } catch (error) {
    return errorResponse(error);
  }
};
