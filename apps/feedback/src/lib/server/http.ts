import { json, type RequestEvent } from "@sveltejs/kit";
import { MAX_NAME } from "./replies/name";
import { LinearError } from "./linear/client";
import { TeamUnavailableError } from "./linear/workspace";

/** An error whose message is safe to show to the person making the request. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

export const notConnected = () => new RequestError(503, "This portal is not connected yet.");

export function errorResponse(error: unknown, headers: Record<string, string> = {}) {
  let status = 503;
  let message = "Something went wrong. Try again shortly.";
  if (error instanceof RequestError) ({ status, message } = error);
  else {
    // Only our own error text is logged: other messages can carry what people typed.
    console.error(error instanceof LinearError || error instanceof TeamUnavailableError ? error.message : `Request failed: ${(error as Error)?.name ?? "Error"}`);
  }
  return json({ error: message }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** Reads at most `limit` bytes, whatever Content-Length claims. */
export async function readBody(request: Request, limit: number) {
  return (await readBytes(request, limit)).toString("utf8");
}

export async function readBytes(request: Request, limit: number) {
  const tooLarge = () => new RequestError(413, "That is too large to send.");
  if (Number(request.headers.get("Content-Length") ?? 0) > limit) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of (request.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
  } catch (error) {
    // The Node server enforces BODY_SIZE_LIMIT itself.
    if ((error as { status?: number }).status === 413) throw tooLarge();
    throw error;
  }
  return Buffer.concat(chunks);
}

export async function readJson(request: Request, limit = 32 * 1024): Promise<Record<string, unknown>> {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    throw new RequestError(400, "Send the request as JSON.");
  }
  const body = await readBody(request, limit);
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new RequestError(400, "The request was not valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError(400, "The request was not a JSON object.");
  }
  return value as Record<string, unknown>;
}

/**
 * Cookie-authenticated changes must come from the portal's own pages. SvelteKit
 * only checks the origin of form posts, and sibling subdomains share "same site".
 */
export function requireSameOrigin(event: RequestEvent) {
  const origin = event.request.headers.get("Origin");
  if (origin !== event.url.origin) throw new RequestError(403, "Open the portal and try again.");
}

/** The name someone typed about themselves, trimmed, or "" when they gave none. */
export function parseName(value: unknown) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new RequestError(400, "The name could not be read.");
  const name = value.trim();
  if (Array.from(name).length > MAX_NAME) throw new RequestError(400, `Keep the name under ${MAX_NAME} characters.`);
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) throw new RequestError(400, "Write the name on one line.");
  return name;
}
