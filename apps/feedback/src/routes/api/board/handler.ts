import { json } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { viewBoard } from "$lib/server/board/service";
import { errorResponse } from "$lib/server/http";
import { readSession } from "$lib/server/session";
import type { RequestHandler } from "$lib/server/request";

export const GET: RequestHandler = async ({ cookies }) => {
  try {
    const config = getConfig();
    const items = await viewBoard(config, readSession(config, cookies));
    return json({ items }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
};
