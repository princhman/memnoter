import type { RequestEvent } from "$lib/server/request";
import { getConfig } from "./app-config";
import { saveProfile } from "./auth/profile";
import { rememberName } from "./board/service";
import type { Config } from "./config";
import { parseName, RequestError, requireSameOrigin } from "./http";
import { rateLimit } from "./rate-limit";
import { readSession, startSession, type Session } from "./session";

/** The checks every change to the board starts with. */
export async function signedInChange(event: RequestEvent) {
  requireSameOrigin(event);
  await rateLimit(event, "WRITE_LIMITER");
  const config = getConfig();
  const session = readSession(config, event.cookies);
  if (!session) throw new RequestError(401, "Sign in first.");
  return { config, session };
}

/**
 * Someone signed in without a name may give one along with a change. `change`
 * runs with it, and their session keeps it once that has worked.
 */
export async function withName<Result>(
  event: RequestEvent,
  config: Config,
  session: Session,
  value: unknown,
  change: (session: Session) => Promise<Result>,
) {
  const name = session.kind === "email" && !session.name ? parseName(value) : "";
  if (session.kind !== "email" || !name) return change(session);
  const named = { ...session, name };
  const result = await change(named);
  await saveProfile(config, session.email, name);
  await rememberName(config, session.email, name);
  startSession(config, event.cookies, named);
  return result;
}
