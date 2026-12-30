import { getConfig } from "$lib/server/app-config";
import { errorResponse, readBytes, RequestError } from "$lib/server/http";
import { isUuid } from "$lib/server/identity";
import { queueReply } from "$lib/server/replies/queue";
import { isRecent, signedByLinear } from "$lib/server/replies/webhook";
import type { RequestHandler } from "$lib/server/request";

// Linear calls this for every new comment. Only a possible reply is looked into.
export const POST: RequestHandler = async (event) => {
  try {
    const config = getConfig();
    // Without the signing secret nothing here can be trusted.
    if (!config.replies) throw new RequestError(503, "Replies are not set up on this server.");
    const body = await readBytes(event.request, 1024 * 1024);
    if (!signedByLinear(body, event.request.headers.get("Linear-Signature"), config.webhookSecret)) {
      throw new RequestError(401, "The signature does not match.");
    }
    const payload = JSON.parse(body.toString("utf8"));
    if (!isRecent(payload?.webhookTimestamp)) throw new RequestError(401, "This delivery is too old.");
    const { type, action, data } = payload;
    if (type === "Comment" && action === "create" && data?.parentId && data.issueId && isUuid(data.id)) {
      if (!data.botActor && !data.externalUserId) await queueReply(config, event.platform, data.id.toLowerCase());
    }
    return new Response(null, { status: 200 });
  } catch (error) {
    return errorResponse(error);
  }
};
