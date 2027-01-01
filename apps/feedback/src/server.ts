import { getConfig } from "./lib/server/app-config";
import { ConfigError } from "./lib/server/config";
import { hasConversations } from "./lib/server/conversations/account-api";
import { corsFor } from "./lib/server/cors";
import { Cookies, requests, type RequestEvent } from "./lib/server/request";
import { connect, load } from "./routes/page";
import { routes } from "./routes";
import { shell } from "./skeleton";
import { apiPath, SESSION } from "./lib/utils/pages";

export function page(html: string, brand: string, path: string) {
  const dark = brand.toLowerCase() === "needline";
  return html
    .replace("%portal.brand%", brand.toLowerCase().replace(/[^a-z0-9]+/g, "-"))
    .replace("%portal.theme%", dark ? "dark" : "system")
    .replace("%portal.class%", dark ? "dark" : "")
    .replace("%portal.shell%", () => shell(path, brand));
}

function find(event: RequestEvent, path: string) {
  for (const [pattern, handlers] of routes) {
    const match = pattern.exec(path);
    if (match) return { handlers, event: { ...event, params: match.groups ?? {} } };
  }
  return null;
}

/** What the page would ask for first. Anything that fails or is slow is left for it to ask itself. */
async function answers(event: RequestEvent) {
  const path = apiPath(event.url.pathname);
  const data = async () => {
    const found = find(event, path);
    const response = await found?.handlers.GET?.(found.event);
    return response?.ok ? response.json() : undefined;
  };
  const late = new Promise<undefined>((resolve) => setTimeout(resolve, 4_000));
  const sent = [[SESSION, load(event)] as const, [path, data()] as const].map(async ([name, answer]) => {
    const value = await Promise.race([answer, late]).catch(() => undefined);
    return value === undefined ? [] : [[name, value]];
  });
  return Object.fromEntries((await Promise.all(sent)).flat());
}

/** The page goes out at once and its data after it, in one response. */
function stream(html: string, event: RequestEvent) {
  const end = html.lastIndexOf("</body>");
  const data = answers(event);
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(html.slice(0, end)));
      // Escaped, so nothing anyone wrote can close the script.
      const json = JSON.stringify(await data).replace(/</g, "\\u003c");
      controller.enqueue(encoder.encode(`<script type="application/json" id="answers">${json}</script>${html.slice(end)}`));
      controller.close();
    },
  });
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
    const shown = page(html, config.brand, path);
    return new Response(request.method === "GET" ? stream(shown, event) : shown, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  const found = find(event, path);
  if (!found) return new Response("Not found", { status: 404 });
  const handler = Object.hasOwn(found.handlers, request.method) && found.handlers[request.method];
  return handler ? handler(found.event) : new Response(null, { status: 405 });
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
