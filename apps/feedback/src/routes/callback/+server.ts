import { redirect, error, isHttpError, isRedirect } from "@sveltejs/kit";
import { getConfig } from "$lib/server/app-config";
import { secretsMatch } from "$lib/server/identity";
import { exchangeCodeForToken } from "$lib/server/linear/auth";
import { linearFor, LinearError } from "$lib/server/linear/client";
import { ensureLabel, portalTeam, TeamUnavailableError } from "$lib/server/linear/workspace";
import { STATE_COOKIE } from "$lib/server/oauth-state";
import { installToken, isInstalled } from "$lib/server/store/token-actions";
import { saveSettings } from "$lib/server/store/settings-actions";

import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, cookies }) => {
  const config = getConfig();
  const expected = cookies.get(STATE_COOKIE);
  const state = url.searchParams.get("state");
  cookies.delete(STATE_COOKIE, { path: "/callback" });
  // Only the browser that entered the setup secret holds the matching state.
  if (!expected || !state || !secretsMatch(state, expected)) {
    error(400, "This Linear connection link has expired. Start again from the portal.");
  }
  const code = url.searchParams.get("code");
  if (!code) error(400, "Missing Linear OAuth code");

  if (await isInstalled()) error(409, "A Linear workspace is already connected.");

  try {
    const tokens = await exchangeCodeForToken(code);
    if (!tokens.access_token || !tokens.refresh_token || !tokens.expires_in) {
      throw new Error("Missing token data");
    }
    // Set the workspace up before saving, so a failure can simply be retried.
    const linear = linearFor(tokens.access_token);
    // The team first, so a failed connection leaves nothing behind in the workspace.
    const team = await portalTeam(linear, config, { connecting: true });
    const labelId = await ensureLabel(linear, config);
    if (!(await installToken(tokens.access_token, tokens.refresh_token, tokens.expires_in))) {
      error(409, "A Linear workspace is already connected.");
    }
    await saveSettings(team.id, labelId);
  } catch (failure) {
    if (isHttpError(failure) || isRedirect(failure)) throw failure;
    if (failure instanceof TeamUnavailableError) {
      console.error(failure.message);
      error(400, failure.message);
    }
    console.error(`Linear connection failed: ${failure instanceof LinearError ? failure.message : (failure as Error).name}`);
    error(500, "Linear could not be connected. Start again from the portal.");
  }

  redirect(302, "/");
};
