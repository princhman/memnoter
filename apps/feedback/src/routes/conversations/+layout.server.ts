import { error } from "@sveltejs/kit";
import { getConfig } from "$lib/server/app-config";
import { hasConversations } from "$lib/server/conversations/account-api";
import { readSession } from "$lib/server/session";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = ({ cookies }) => {
  const config = getConfig();
  if (!hasConversations(config)) error(404, "Not found");
  const session = readSession(config, cookies);
  return { email: session?.email ?? null, maxVideoMb: config.maxVideoMb };
};
