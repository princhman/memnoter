import { json } from "$lib/server/request";
import { castVote, removeVote } from "$lib/server/board/service";
import { errorResponse, readJson, RequestError } from "$lib/server/http";
import { signedInChange, withName } from "$lib/server/signed-in";
import type { RequestHandler } from "$lib/server/request";

export const PUT: RequestHandler = async (event) => {
  try {
    const { config, session } = await signedInChange(event);
    const { reason, urgent, name } = await readJson(event.request);
    if (reason !== undefined && (typeof reason !== "string" || reason.length > 5000)) {
      throw new RequestError(400, "Keep the reason under 5000 characters.");
    }
    const change = { reason: reason?.trim(), urgent: typeof urgent === "boolean" ? urgent : undefined };
    const vote = (named: typeof session) => castVote(config, named, event.params.id!, change);
    return json(await withName(event, config, session, name, vote));
  } catch (error) {
    return errorResponse(error);
  }
};

export const DELETE: RequestHandler = async (event) => {
  try {
    const { config, session } = await signedInChange(event);
    return json(await removeVote(config, session, event.params.id));
  } catch (error) {
    return errorResponse(error);
  }
};
