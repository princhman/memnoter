import { json } from "$lib/server/request";
import { errorResponse, readJson, RequestError } from "$lib/server/http";
import { normalizeEmail } from "$lib/server/identity";
import { signedInChange, withName } from "$lib/server/signed-in";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = async (event) => {
  try {
    const { config, session } = await signedInChange(event);
    const body = await readJson(event.request);
    if (session.kind !== "email" || session.email !== normalizeEmail(body.email)) {
      throw new RequestError(401, "Sign in again to save your name.");
    }
    await withName(event, config, session, body.name, async () => undefined);
    return json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
};
