import { getConfig } from "./lib/server/app-config";
import { ConfigError } from "./lib/server/config";
import { hasConversations } from "./lib/server/conversations/account-api";
import { corsFor } from "./lib/server/cors";
import { Cookies, requests, type RequestEvent } from "./lib/server/request";
import { connect, load } from "./routes/page";
import { routes } from "./routes";

export function page(html: string, brand: string) {
  const dark = brand.toLowerCase() === "needline";
  return html
    .replace("%portal.brand%", brand.toLowerCase().replace(/[^a-z0-9]+/g, "-"))
    .replace("%portal.theme%", dark ? "dark" : "system")
    .replace("%portal.class%", dark ? "dark" : "");
}

async function route(event: RequestEvent, html: string) {
  const config = getConfig();
  const { request, url } = event;
  const path = url.pathname;
  if (path === "/" && request.method === "POST" && url.searchParams.has("/connect")) {
    if (request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
    return connect(event);
  }
  if (request.method === "GET" && path === "/api/session") return Response.json(await load(event));
  if (
    ["GET", "HEAD"].includes(request.method) &&
    (path === "/" || (/^\/conversations(?:\/[^/]+)?\/?$/.test(path) && hasConversations(config)))
  ) {
    return new Response(page(html, config.brand), { headers: { "Content-Type": "text/html; charset=utf-8" } });
  }
  for (const [pattern, handlers] of routes) {
    const match = pattern.exec(path);
    if (!match) continue;
    event.params = match.groups ?? {};
    const handler = Object.hasOwn(handlers, request.method) && handlers[request.method];
    return handler ? handler(event) : new Response(null, { status: 405 });
  }
  return new Response("Not found", { status: 404 });
}

export function serve(request: Request, html: string, platform?: App.Platform) {
  const url = new URL(request.url);
  const cookies = new Cookies(request.headers.get("cookie") ?? "", !!platform || url.protocol === "https:");
  const event = {
    request,
    url,
    platform,
    cookies,
    params: {},
    getClientAddress: () => (platform && request.headers.get("CF-Connecting-IP")) || "local",
  };
  return requests.run(event, async () => {
    let result: Response;
    try {
      result = await route(event, html);
    } catch (error) {
      if (error instanceof Response) result = error;
      else {
        console.error(error instanceof ConfigError ? error.message : "Portal request failed");
        const message = "This portal is being configured. Please try again later.";
        const init = { status: 503, headers: { "Retry-After": "300", ...corsFor(url.pathname) } };
        result = url.pathname.startsWith("/api/")
          ? Response.json({ error: message }, init)
          : new Response(message, init);
      }
    }
    for (const value of cookies.changes) result.headers.append("Set-Cookie", value);
    if (!result.headers.has("Cache-Control")) result.headers.set("Cache-Control", "no-store");
    return result;
  });
}
