import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";

const CODE_TTL_MS = 10 * 60 * 1000;
const RESEND_AFTER_MS = 30 * 1000;
const MAX_ATTEMPTS = 5;
const encoder = new TextEncoder();

// A null hash marks a review challenge. Its code comes from the active Worker secret.
type Pending = { codeHash: string | null; expiresAt: number; sentAt: number; attempts: number; emailOnly?: boolean };
type FeedbackPending = Pending & { issuedAt: number };
type VerifiedSessions = Record<string, number>;

type ResendWait = { retryAfterMs: number };
export type StartResult = { code: string | null } | ResendWait;

// One per email address: maps it to a stable user id and holds the pending
// sign-in code. Only a hash of the code is stored.
export class Account extends DurableObject<Env> {
  async startSignIn(review: boolean, emailOnly: boolean): Promise<StartResult> {
    const code = review ? null : randomCode();
    const codeHash = code === null ? null : await sha256(code);
    const now = Date.now();
    const pending = await this.ctx.storage.get<Pending>("pending");
    if (pending && now - pending.sentAt < RESEND_AFTER_MS) {
      return { retryAfterMs: RESEND_AFTER_MS - (now - pending.sentAt) };
    }
    await this.ctx.storage.put("pending", {
      ...newChallenge(codeHash, now),
      emailOnly,
    } satisfies Pending);
    return { code };
  }

  // The identity and whether it used an email-only challenge. Each challenge works once.
  async verify(code: string, reviewCode?: string) {
    const codeHash = await sha256(code);
    const reviewHash = reviewCode === undefined ? null : await sha256(reviewCode);
    const pending = await this.ctx.storage.get<Pending>("pending");
    if (!pending) return null;
    const expectedHash = pending.codeHash ?? reviewHash;
    if (expectedHash === null || (pending.codeHash !== null && reviewHash !== null)) return null;
    if (!(await this.consumeCode("pending", pending, codeHash, expectedHash))) return null;
    let userId = await this.ctx.storage.get<string>("userId");
    if (!userId) {
      userId = crypto.randomUUID();
      await this.ctx.storage.put("userId", userId);
    }
    return { userId, emailVerified: pending.emailOnly === true };
  }

  async feedbackVerified(userId: string, issuedAt: number) {
    const stored = await this.ctx.storage.get<VerifiedSessions>("feedbackVerified");
    return (stored?.[`${userId}:${issuedAt}`] ?? 0) > Date.now();
  }

  async startFeedbackVerification(userId: string, issuedAt: number): Promise<{ code: string } | ResendWait | null> {
    const code = randomCode();
    const codeHash = await sha256(code);
    if (await this.ctx.storage.get<string>("userId") !== userId) return null;
    const now = Date.now();
    const pending = await this.ctx.storage.get<FeedbackPending>("feedbackPending");
    if (pending && now - pending.sentAt < RESEND_AFTER_MS) {
      return { retryAfterMs: RESEND_AFTER_MS - (now - pending.sentAt) };
    }
    await this.ctx.storage.put("feedbackPending", { ...newChallenge(codeHash, now), issuedAt } satisfies FeedbackPending);
    return { code };
  }

  async verifyFeedback(userId: string, issuedAt: number, expiresAt: number, code: string) {
    const codeHash = await sha256(code);
    const key = `${userId}:${issuedAt}`;
    return this.ctx.storage.transaction(async tx => {
      if (await tx.get<string>("userId") !== userId) return false;
      const stored = await tx.get<VerifiedSessions>("feedbackVerified") ?? {};
      const now = Date.now();
      if (stored[key] > now) return true;
      const pending = await tx.get<FeedbackPending>("feedbackPending");
      if (!pending?.codeHash || pending.issuedAt !== issuedAt) return false;
      if (!(await this.consumeCode("feedbackPending", pending, codeHash, pending.codeHash, tx))) return false;
      const active = Object.fromEntries(Object.entries(stored).filter(([, expiry]) => expiry > now));
      await tx.put("feedbackVerified", { ...active, [key]: expiresAt });
      return true;
    });
  }

  private async consumeCode(key: string, pending: Pending, codeHash: string, expectedHash: string,
    storage: Pick<DurableObjectStorage, "put" | "delete"> = this.ctx.storage) {
    if (Date.now() > pending.expiresAt || pending.attempts >= MAX_ATTEMPTS) return false;
    if (!crypto.subtle.timingSafeEqual(encoder.encode(codeHash), encoder.encode(expectedHash))) {
      await storage.put(key, { ...pending, attempts: pending.attempts + 1 });
      return false;
    }
    await storage.delete(key);
    return true;
  }

  async deleteIfMatches(userId: string): Promise<void> {
    // A retry for the old vault must leave any replacement account alone.
    if (await this.ctx.storage.get<string>("userId") === userId) await this.ctx.storage.deleteAll();
  }
}

function newChallenge(codeHash: string | null, now: number): Pending {
  return { codeHash, expiresAt: now + CODE_TTL_MS, sentAt: now, attempts: 0 };
}

function randomCode() {
  const [value] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 1_000_000).padStart(6, "0");
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
