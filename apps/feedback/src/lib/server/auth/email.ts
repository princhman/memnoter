import { randomInt } from "node:crypto";
import type { Config } from "../config";
import { hmac } from "../identity";
import { RequestError } from "../http";
import { start, verify, type Challenge } from "./challenge";

// Node has no Durable Objects; codes live in memory for local development.
const local = new Map<string, Challenge>();

async function step(
  platform: App.Platform | undefined,
  account: string,
  action: "start" | "verify",
  codeHash: string,
): Promise<{ retryAfterMs: number; ok: boolean }> {
  if (platform && "env" in platform) {
    const namespace = platform.env.SIGN_IN;
    if (!namespace) throw new Error("Missing Cloudflare SIGN_IN binding");
    const response = await namespace.getByName(account).fetch(`https://sign-in/${action}`, {
      method: "POST",
      body: JSON.stringify({ codeHash }),
    });
    if (!response.ok) throw new Error("Unable to reach the sign-in store");
    return (await response.json()) as { retryAfterMs: number; ok: boolean };
  }
  const result = (action === "start" ? start : verify)(local.get(account) ?? null, codeHash, Date.now());
  if (result.next) local.set(account, result.next);
  return { retryAfterMs: 0, ok: false, ...result };
}

const accountFor = (config: Config, email: string) => hmac(config.identitySecret, "account", email);
const codeHashFor = (config: Config, email: string, code: string) =>
  hmac(config.identitySecret, "code", `${email}\0${code}`);

/** Every address gets the same answer: nothing here reveals who has signed in before. */
export async function sendCode(config: Config, platform: App.Platform | undefined, email: string) {
  const sender = platform && "env" in platform ? platform.env.EMAIL : undefined;
  if (!config.devReturnCode && !sender) {
    throw new RequestError(503, "Email sign-in is not set up yet.");
  }
  const code = String(randomInt(1_000_000)).padStart(6, "0");
  const { retryAfterMs } = await step(platform, accountFor(config, email), "start", codeHashFor(config, email, code));
  if (retryAfterMs > 0) {
    const minutes = Math.ceil(retryAfterMs / 60_000);
    throw new RequestError(429, `A code was sent recently. Try again in ${minutes === 1 ? "a minute" : `${minutes} minutes`}.`);
  }
  if (config.devReturnCode) return { devCode: code };
  try {
    await sender!.send({
      to: email,
      from: { email: config.emailFrom, name: config.brand },
      subject: `Your ${config.brand} code: ${code}`,
      text: `Your ${config.brand} sign-in code is ${code}. It expires in 10 minutes.\n\nIf you did not ask for it, you can ignore this email.`,
    });
  } catch {
    throw new RequestError(503, "The code could not be sent. Try again shortly.");
  }
  return {};
}

export async function checkCode(config: Config, platform: App.Platform | undefined, email: string, code: string) {
  const { ok } = await step(platform, accountFor(config, email), "verify", codeHashFor(config, email, code));
  return ok;
}
