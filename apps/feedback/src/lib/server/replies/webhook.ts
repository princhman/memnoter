import { createHmac, timingSafeEqual } from "node:crypto";

// Linear retries after a minute, an hour and six hours, and does not say whether
// a retry is stamped afresh. A job per comment stops any replay sending twice.
export const MAX_WEBHOOK_AGE_MS = 8 * 60 * 60_000;

export function signedByLinear(body: Buffer, signature: string | null, secret: string) {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  return timingSafeEqual(createHmac("sha256", secret).update(body).digest(), Buffer.from(signature, "hex"));
}

export function isRecent(timestamp: unknown, now = Date.now()) {
  return typeof timestamp === "number" && now - timestamp <= MAX_WEBHOOK_AGE_MS && timestamp - now <= 60_000;
}
