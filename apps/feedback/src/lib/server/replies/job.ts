// One job per comment: check it, send it at most once, then say what happened.
// It keeps no addresses or message text.
import type { Config } from "../config";
import { replyHeaders } from "./address";
import { LinearError, type Linear } from "../linear/request";
import { addNote, decide, markSent, type Thread } from "./deliver";
import type { Email } from "./email";
import type { FetchUpload } from "./files";
import type { Threading } from "./mail";

export interface Job {
  commentId: string;
  phase: "queued" | "sending" | "sent" | "note" | "done";
  attempts: number;
  note?: string;
  thread?: Thread;
}

export interface JobHost {
  load(): Promise<Job | null>;
  /** Must be durable when it resolves: a send follows. */
  save(job: Job): Promise<void>;
  clear(): Promise<void>;
  wake(delayMs: number): Promise<void>;
}

export interface Workspace {
  linear: Linear;
  fetchUpload: FetchUpload;
}

export interface JobServices {
  config: Config;
  connect: () => Promise<Workspace | null>;
  /** The headers of their last answer, if they have sent one. */
  threading: (threadId: string) => Promise<Threading | null>;
  send: (email: Email) => Promise<void>;
}

// Retrying only ever repeats reads, the reaction and the note, never a send.
const RETRY_MS = [2_000, 10_000, 60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];
const KEEP_MS = 7 * 24 * 60 * 60_000;
const UNCLEAR = "This may not have been sent: the email service did not confirm it. Check before writing again.";

/** Error codes of Cloudflare's email binding that mean nothing went out. */
const NOT_SENT: Record<string, string> = {
  E_VALIDATION_ERROR: "the email service rejected the message or the address",
  E_RECIPIENT_NOT_ALLOWED: "the email service does not allow sending to this address",
  E_RECIPIENT_PLAN_RESTRICTED: "the Cloudflare plan does not allow sending to this address",
  E_RECIPIENT_SUPPRESSED: "this address is blocked after an earlier bounce or complaint",
  E_DELIVERY_FAILED: "their mail server refused it",
  E_RATE_LIMIT_EXCEEDED: "too many emails were sent at once, so reply again in a few minutes",
  E_DAILY_LIMIT_EXCEEDED: "the daily email limit was reached",
  E_EMAIL_SENDING_NOT_READY: "email sending is not ready yet",
  E_SENDER_NOT_VERIFIED: "the sender address is not set up in Cloudflare",
  E_SENDER_DOMAIN_NOT_AVAILABLE: "the sender domain is not set up in Cloudflare",
  E_ACCOUNT_SUSPENDED: "email sending is suspended on the Cloudflare account",
  E_CONTENT_TOO_LARGE: "the message is too large to email",
  E_TOO_MANY_ATTACHMENTS: "it has too many files",
  E_HEADER_NOT_ALLOWED: "the email service refused a header",
  E_NOT_CONFIGURED: "email sending is not set up on the server",
};

function sendFailure(error: unknown) {
  const { code, message } = error as { code?: unknown; message?: unknown };
  const known = Object.keys(NOT_SENT).find((name) => code === name || String(message).includes(name));
  // The code only: the message can hold the address.
  console.error(`Reply email failed: ${known ?? "unknown error"}`);
  return known ? `Not sent: ${NOT_SENT[known]}.` : UNCLEAR;
}

export async function queueJob(host: JobHost, commentId: string) {
  // A repeated or simultaneous delivery finds the job and adds nothing.
  if (await host.load()) return;
  await host.save({ commentId, phase: "queued", attempts: 0 });
  await host.wake(0);
}

export async function runJob(host: JobHost, { config, connect, threading, send }: JobServices) {
  const job = await host.load();
  if (!job) return;
  if (job.phase === "done") return host.clear();
  // Still "sending" means the last run died with the outcome unknown.
  if (job.phase === "sending") Object.assign(job, { phase: "note", note: UNCLEAR, attempts: 0 });
  try {
    const workspace = await connect();
    if (!workspace) throw new Error("Linear is not connected");
    const { linear, fetchUpload } = workspace;

    if (job.phase === "queued") {
      const decision = await decide(linear, config, job.commentId, fetchUpload);
      if (decision.action === "ignore") return host.clear();
      if (decision.action === "wait") {
        job.attempts = 0;
        await host.save(job);
        return host.wake(decision.ms);
      }
      job.thread = { threadId: decision.threadId, issueId: decision.issueId };
      job.attempts = 0;
      if (decision.action === "note") Object.assign(job, { phase: "note", note: decision.note });
      else if (decision.action === "show") job.phase = "sent";
      else {
        const headers = replyHeaders(config, decision.threadId, await threading(decision.threadId));
        if (headers) decision.email.headers = headers;
        job.phase = "sending";
        await host.save(job);
        await host.wake(2 * 60_000);
        try {
          await send(decision.email);
          job.phase = "sent";
        } catch (error) {
          Object.assign(job, { phase: "note", note: sendFailure(error) });
        }
      }
      await host.save(job);
    }

    if (job.phase === "sent") await markSent(linear, config, job.commentId);
    else if (job.phase === "note") await addNote(linear, config, job.commentId, job.thread!, job.note!);
    job.phase = "done";
  } catch (error) {
    console.error(error instanceof LinearError ? error.message : "Reply job failed");
    if (job.attempts < RETRY_MS.length) {
      const delay = RETRY_MS[job.attempts++];
      await host.save(job);
      return host.wake(delay);
    }
    // Kept as done, so a late redelivery cannot send it again.
    job.phase = "done";
  }
  await host.save(job);
  await host.wake(KEEP_MS);
}
