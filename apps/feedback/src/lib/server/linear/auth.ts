import { getConfig } from "../app-config";

const TOKEN_URL = "https://api.linear.app/oauth/token";

export function authorizeUrl(state: string) {
  const { clientId, baseUrl } = getConfig();
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${baseUrl}/callback`,
    response_type: "code",
    scope: "read,write,customer:read,customer:write",
    state,
    actor: "app",
  });
  return `https://linear.app/oauth/authorize?${params}`;
}

async function tokenRequest(fields: Record<string, string>) {
  const { clientId, clientSecret } = getConfig();
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, client_id: clientId, client_secret: clientSecret }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Linear OAuth token request failed (${response.status})`);
  return (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
}

export const exchangeCodeForToken = (code: string) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: `${getConfig().baseUrl}/callback` });

export const refreshLinearToken = (refreshToken: string) =>
  tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken });
