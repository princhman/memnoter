import { redirect } from "@sveltejs/kit";
import { endSession } from "$lib/server/session";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ cookies }) => {
  endSession(cookies);
  redirect(302, "/");
};
