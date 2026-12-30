import type { RequestEvent } from "$lib/server/request";
import { RequestError } from "./http";

const LIMITS = {
  AUTH_LIMITER: 10,
  FEEDBACK_LIMITER: 5,
  VIDEO_LIMITER: 3,
  WRITE_LIMITER: 30,
  READ_LIMITER: 120,
} as const;

// Used where there is no rate limit binding (Node, or a Worker without one).
const windows = new Map<string, { count: number; until: number }>();

export async function rateLimit(event: RequestEvent, name: keyof typeof LIMITS) {
  const key = event.getClientAddress();
  const { platform } = event;
  const binding = platform && "env" in platform ? platform.env[name] : undefined;
  let allowed: boolean;
  if (binding) {
    allowed = (await binding.limit({ key })).success;
  } else {
    const now = Date.now();
    if (windows.size > 10_000) {
      for (const [id, window] of windows) if (window.until <= now) windows.delete(id);
    }
    const id = `${name}:${key}`;
    const window = windows.get(id);
    if (window && window.until > now) window.count++;
    else windows.set(id, { count: 1, until: now + 60_000 });
    allowed = windows.get(id)!.count <= LIMITS[name];
  }
  if (!allowed) throw new RequestError(429, "Too many requests. Wait a minute and try again.");
}
