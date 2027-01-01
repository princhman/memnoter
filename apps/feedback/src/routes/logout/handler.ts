import { redirect } from "$lib/server/request";
import { endSession } from "$lib/server/session";
import type { RequestHandler } from "$lib/server/request";

export const GET: RequestHandler = async ({ cookies }) => {
  endSession(cookies);
  redirect(302, "/");
};
