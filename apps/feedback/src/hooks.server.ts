import type { Handle, HandleServerError } from "@sveltejs/kit";
import { getConfig } from "$lib/server/app-config";
import { ConfigError, type Config } from "$lib/server/config";
import { corsFor } from "$lib/server/cors";
import { LinearError } from "$lib/server/linear/client";

let reported = false;

export const handle: Handle = async ({ event, resolve }) => {
  let config: Config;
  try {
    config = getConfig();
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    // The message names variables only, and goes to the operator's log rather than visitors.
    if (!reported) console.error(`Configuration error: ${error.message}`);
    reported = true;
    const headers = { "Retry-After": "300", "Cache-Control": "no-store" };
    const message = "This portal is being configured. Please try again later.";
    if (!event.url.pathname.startsWith("/api/")) return new Response(message, { status: 503, headers });
    return Response.json(
      { error: message },
      { status: 503, headers: { ...headers, ...corsFor(event.url.pathname) } },
    );
  }

  const brand = config.brand.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  // The demo brand is dark only; other brands follow the visitor's system setting.
  const theme = brand === "needline" ? "dark" : "system";
  return resolve(event, {
    transformPageChunk: ({ html }) =>
      html
        .replace("%portal.brand%", brand)
        .replace("%portal.theme%", theme)
        .replace("%portal.class%", theme === "dark" ? "dark" : ""),
  });
};

// The default handler logs whole errors, which can hold what people typed.
export const handleError: HandleServerError = ({ error, event, status }) => {
  if (status !== 404) {
    const detail = error instanceof LinearError || error instanceof ConfigError ? error.message : (error as Error)?.name;
    console.error(`${status} on ${event.route.id}: ${detail ?? "Error"}`);
  }
};
