import { error, redirect } from "$lib/server/request";
import type { RequestHandler } from "$lib/server/request";
import { getConfig } from "$lib/server/app-config";
import { verifyBridgeUser } from "$lib/server/auth/bridge";
import { startSession } from "$lib/server/session";

export const GET: RequestHandler = async ({ url, cookies }) => {
  const config = getConfig();
  if (config.authMode !== "bridge") error(404, "Not found");
  const encryptedUser = url.searchParams.get("user");
  if (!encryptedUser) error(400, "User param is required");

  let user;
  try {
    user = verifyBridgeUser(encryptedUser, config.bridgePublicKey);
  } catch {
    error(400, "The sign-in link could not be verified.");
  }
  startSession(config, cookies, { kind: "bridge", ...user });
  redirect(302, "/");
};
