import { randomBytes } from "node:crypto";
import { fail, redirect } from "@sveltejs/kit";
import { dev } from "$app/environment";
import { getConfig } from "$lib/server/app-config";
import { hasConversations } from "$lib/server/conversations/account-api";
import { RequestError } from "$lib/server/http";
import { secretsMatch } from "$lib/server/identity";
import { authorizeUrl } from "$lib/server/linear/auth";
import { getLinear } from "$lib/server/linear/client";
import { STATE_COOKIE } from "$lib/server/oauth-state";
import { rateLimit } from "$lib/server/rate-limit";
import { readSession } from "$lib/server/session";
import { isInstalled } from "$lib/server/store/token-actions";

import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ cookies }) => {
  const config = getConfig();
  const connected = (await getLinear()) !== null;
  const session = readSession(config, cookies);
  const bridgeLogin =
    config.authMode === "bridge" && config.authUrl
      ? `${config.authUrl}?${new URLSearchParams({ callback_url: `${config.baseUrl}/callback/company` })}`
      : null;

  return {
    connected,
    canConnect: !!(config.clientId && config.baseUrl),
    hasSetupSecret: !!config.setupSecret,
    authMode: config.authMode,
    reviewRequired: config.reviewRequired,
    repliesByEmail: config.replies && config.authMode === "email",
    loginUrl: bridgeLogin,
    user: session ? { email: session.email, name: session.kind === "bridge" ? session.name : null } : null,
    // Whether to offer the Name field. The name itself stays in the sealed cookie.
    askName: session?.kind === "email" && session.name === undefined,
    conversations: session?.kind === "email" && hasConversations(config),
  };
};

export const actions: Actions = {
  connect: async (event) => {
    try {
      await rateLimit(event, "AUTH_LIMITER");
    } catch (error) {
      if (error instanceof RequestError) return fail(error.status, { message: error.message });
      throw error;
    }
    const config = getConfig();
    const secret = String((await event.request.formData()).get("secret") ?? "");
    if (!config.setupSecret || !secretsMatch(secret, config.setupSecret)) {
      return fail(403, { message: "That setup secret is not right." });
    }
    if (await isInstalled()) return fail(409, { message: "A Linear workspace is already connected." });

    const state = randomBytes(32).toString("base64url");
    event.cookies.set(STATE_COOKIE, state, {
      path: "/callback",
      httpOnly: true,
      sameSite: "lax",
      secure: !dev,
      maxAge: 600,
    });
    redirect(303, authorizeUrl(state));
  },
};
