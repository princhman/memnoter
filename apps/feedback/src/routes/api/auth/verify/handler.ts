import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { checkCode } from "$lib/server/auth/email";
import { firstSignIn, saveProfile } from "$lib/server/auth/profile";
import { rememberName } from "$lib/server/board/service";
import { errorResponse, parseName, readJson, RequestError, requireSameOrigin } from "$lib/server/http";
import { normalizeEmail } from "$lib/server/identity";
import { rateLimit } from "$lib/server/rate-limit";
import { startSession } from "$lib/server/session";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = async (event) => {
  try {
    requireSameOrigin(event);
    await rateLimit(event, "AUTH_LIMITER");
    const config = getConfig();
    if (config.authMode !== "email") throw new RequestError(404, "Email sign-in is not used here.");
    const body = await readJson(event.request);
    const email = normalizeEmail(body.email);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!email || !/^\d{6}$/.test(code)) throw new RequestError(400, "Enter the 6-digit code.");
    // Checked first, so a name that will not do does not use up the code.
    const name = parseName(body.name);
    if (!(await checkCode(config, event.platform, email, code))) {
      throw new RequestError(401, "That code is wrong or has expired.");
    }
    // Older clients may still supply a name with the code.
    const profile = name ? { name, askName: false } : await firstSignIn(config, email);
    if (name) await saveProfile(config, email, name);
    startSession(config, event.cookies, { kind: "email", email, name: profile.name });
    if (name) await rememberName(config, email, name);
    return json({ email, askName: profile.askName });
  } catch (error) {
    return errorResponse(error);
  }
};
