import { json } from "$lib/server/request";
import { submitRequest } from "$lib/server/board/service";
import { errorResponse, readJson } from "$lib/server/http";
import { signedInChange, withName } from "$lib/server/signed-in";
import type { RequestHandler } from "$lib/server/request";

export const POST: RequestHandler = async (event) => {
  try {
    const { config, session } = await signedInChange(event);
    const { title, reason, urgent, name } = await readJson(event.request);
    const submit = (named: typeof session) => submitRequest(config, named, { title, reason, urgent });
    return json(await withName(event, config, session, name, submit), { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
};
