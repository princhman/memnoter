import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Cookies } from "@sveltejs/kit";
import * as v from "valibot";
import { dev } from "$app/environment";
import { user as bridgeUser } from "$lib/utils/types";
import type { Config } from "./config";

const NAME = "user";
export const SESSION_SECONDS = 60 * 60 * 24 * 30;

const expiresAt = v.number();
// Cookies from before names were asked for have none.
const emailSession = v.object({ kind: v.literal("email"), email: v.string(), name: v.optional(v.string()), exp: expiresAt });
const bridgeSession = v.object({ ...bridgeUser.entries, exp: v.optional(expiresAt) });

export type Session =
  /** `name` is what they say they are called. `until` is when an existing session ends. */
  | { kind: "email"; email: string; name?: string; until?: number }
  | { kind: "bridge"; email: string; name: string; company: string };

export function seal(value: unknown, key: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return [iv, encrypted, cipher.getAuthTag()].map((part) => part.toString("base64url")).join(".");
}

function unseal(value: string, key: string): unknown {
  const [iv, encrypted, tag] = value.split(".").map((part) => Buffer.from(part, "base64url"));
  if (!iv || !encrypted || !tag || tag.length !== 16) return null;
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "base64"), iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8"));
}

export function readSession(config: Config, cookies: Cookies): Session | null {
  const value = cookies.get(NAME);
  if (!value || !config.cookieKey) return null;
  try {
    const data = unseal(value, config.cookieKey);
    if (config.authMode === "email") {
      const session = v.parse(emailSession, data);
      if (session.exp <= Date.now()) return null;
      return { kind: "email", email: session.email, name: session.name, until: session.exp };
    }
    const session = v.parse(bridgeSession, data);
    if (session.exp !== undefined && session.exp <= Date.now()) return null;
    return { kind: "bridge", email: session.email, name: session.name, company: session.company };
  } catch {
    return null;
  }
}

/** Writing to an existing session again keeps when it ends. */
export function startSession(config: Config, cookies: Cookies, session: Session) {
  const identity =
    session.kind === "email"
      ? { kind: session.kind, email: session.email, name: session.name }
      : { email: session.email, name: session.name, company: session.company };
  const exp = (session.kind === "email" && session.until) || Date.now() + SESSION_SECONDS * 1000;
  const value = { ...identity, exp };
  cookies.set(NAME, seal(value, config.cookieKey), {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: !dev,
    maxAge: Math.ceil((exp - Date.now()) / 1000),
  });
}

export const endSession = (cookies: Cookies) => cookies.delete(NAME, { path: "/", secure: !dev });
