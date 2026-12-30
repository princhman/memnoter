import type { TypedDocumentNode } from "@graphql-typed-document-node/core";
import { getConfig } from "../app-config";
import { getToken, isInstalled, saveToken } from "$lib/server/store/token-actions";
import { cloudflareStore } from "../store/backend";
import { token as tokenSchema } from "../store/schema";
import { refreshLinearToken } from "./auth";
import { requester, type Linear } from "./request";
import * as v from "valibot";

export { LinearError, type Linear } from "./request";

export const linearFor = (accessToken: string): Linear => requester(accessToken, getConfig().linearApiUrl);

export async function accessToken() {
  const store = cloudflareStore();
  if (store) {
    const response = await store.fetch("https://installation/token/valid");
    if (!response.ok) throw new Error("Unable to load Linear credentials");
    return v.parse(v.nullable(tokenSchema), await response.json())?.accessToken ?? null;
  }

  // A record written under another key counts as not connected.
  let token = (await isInstalled()) ? await getToken() : null;
  if (token && new Date(token.expiresAt).getTime() <= Date.now()) {
    const refreshed = await refreshLinearToken(token.refreshToken);
    if (!refreshed.access_token || !refreshed.refresh_token || !refreshed.expires_in) {
      throw new Error("Failed to refresh token");
    }
    await saveToken(refreshed.access_token, refreshed.refresh_token, refreshed.expires_in);
    token = await getToken();
  }
  return token?.accessToken ?? null;
}

/** Null until an operator has connected a workspace. */
export async function getLinear(): Promise<Linear | null> {
  const token = await accessToken();
  return token ? linearFor(token) : null;
}
