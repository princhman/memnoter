// Sign-in code rules. State is per email address and only holds a hash of the code.
export const CODE_TTL_MS = 10 * 60 * 1000;
export const RESEND_AFTER_MS = 60 * 1000;
export const MAX_ATTEMPTS = 5;
// A new code resets the attempts, so codes are capped too.
export const MAX_CODES_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;

export interface Challenge {
  codeHash: string | null;
  expiresAt: number;
  attempts: number;
  sent: number[];
}

export function start(current: Challenge | null, codeHash: string, now: number) {
  const sent = (current?.sent ?? []).filter((at) => now - at < HOUR_MS);
  const last = sent.at(-1);
  const wait = Math.max(
    last === undefined ? 0 : last + RESEND_AFTER_MS - now,
    sent.length >= MAX_CODES_PER_HOUR ? sent[0] + HOUR_MS - now : 0,
  );
  if (wait > 0) return { retryAfterMs: wait, next: current };
  const next: Challenge = { codeHash, expiresAt: now + CODE_TTL_MS, attempts: 0, sent: [...sent, now] };
  return { retryAfterMs: 0, next };
}

export function verify(current: Challenge | null, codeHash: string, now: number) {
  if (!current?.codeHash || now > current.expiresAt || current.attempts >= MAX_ATTEMPTS) {
    return { ok: false, next: current };
  }
  // Both sides are fixed-length keyed hashes, so comparison timing reveals nothing useful.
  if (current.codeHash !== codeHash) {
    return { ok: false, next: { ...current, attempts: current.attempts + 1 } };
  }
  // A code works once.
  return { ok: true, next: { ...current, codeHash: null } };
}
