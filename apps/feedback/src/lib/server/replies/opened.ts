// A new email to the support address opens a private issue, as "Contact us" in the
// app does. Anything doubtful goes to the team's mailbox instead. Nothing is sent
// back: an address in From may not be theirs.
import type { Email } from "postal-mime";
import type { Config } from "../config";
import { derivedUuid, hmac } from "../identity";
import { inlineCode, issueTitle, oneLine, quote } from "../markdown";
import { messageExists, saveMessage } from "../message";
import type { Limit } from "./conversation";
import type { InboundServices, Incoming } from "./inbound";
import { automatic, threading } from "./mail";
import { displayName } from "./name";
import { attach, bodyText, MAX_TEXT, messageKey, parse } from "./received";
import { isDeliverable } from "./thread";

const DAY = 24 * 60 * 60_000;
export const PER_SENDER: Limit = { hour: 5, day: 5, keepMs: DAY };
export const FOR_EVERYONE: Limit = { hour: 50, day: 50, keepMs: DAY };

const PROGRAM = /^(no-?reply|do-?not-?reply|notifications?|mailer-daemon|postmaster)([+._-][^@]*)?@/i;

/**
 * Cloudflare puts its own verdict above everything the message came with, so only
 * the first is read. DMARC is the check that vouches for the From address.
 */
export function authenticated(headers: { key: string; value: string }[]) {
  const first = headers.find((header) => header.key === "authentication-results")?.value ?? "";
  // Quoted and bracketed parts carry the sender's own words.
  const plain = first.replace(/"(\\.|[^"\\])*"/g, "").replace(/\([^()]*\)/g, "");
  const [server, ...results] = plain.split(";").map((part) => part.trim().toLowerCase());
  const dmarc = results.filter((result) => result.startsWith("dmarc="));
  return server.split(/\s+/)[0] === "mx.cloudflare.net" && dmarc.length > 0 && dmarc.every((result) => /^dmarc=pass(\s|$)/.test(result));
}

/** The one address in From, or null. A second From header could be the one that was checked. */
function sender(parsed: Email) {
  if (parsed.headers.filter((header) => header.key === "from").length !== 1) return null;
  const address = parsed.from?.address ?? "";
  return isDeliverable(address) ? address : null;
}

export const opensIssues = (config: Config, to: string) =>
  config.emailIssues && !!config.answerAddress && to.trim().toLowerCase() === config.answerAddress;

/** False when this mail is for the mailbox instead. Throws when Linear does not answer. */
export async function openIssue(message: Incoming, services: InboundServices, forward: () => Promise<boolean>) {
  const { config, conversations } = services;
  const no = (reason: string) => {
    console.log(`New mail was not filed: ${reason}`);
    return false;
  };
  const own = [config.emailFrom.toLowerCase(), config.answerAddress];
  const ignored = automatic(message.from, message.headers, own);
  if (ignored) return no(ignored);
  if (message.headers.get("list-unsubscribe") || PROGRAM.test(message.from)) return no("sent by a program");

  const parsed = await parse(message.raw);
  if (!authenticated(parsed.headers)) return no("not authenticated");
  const from = sender(parsed);
  if (!from) return no("no single sender to answer");
  if (PROGRAM.test(from) || own.includes(from.toLowerCase())) return no("sent by a program");
  const subject = Array.from(oneLine(parsed.subject ?? "")).slice(0, 150).join("");
  const full = bodyText(parsed);
  if (!full && !subject && !parsed.attachments.length) return no("it is empty");
  const cut = full.length > MAX_TEXT;
  const text = cut ? `${full.slice(0, MAX_TEXT)}…` : full;

  const connected = await services.connect();
  if (!connected) throw new Error("Linear is not connected");
  const { linear } = connected;
  const issueId = derivedUuid(config.identitySecret, "email-issue", `${from.toLowerCase()}\0${messageKey(parsed)}`);
  // A message already begun is finished, not counted again.
  if (!(await messageExists(linear, issueId))) {
    const key = `intake:${hmac(config.identitySecret, "email-sender", from.toLowerCase()).slice(0, 32)}`;
    if (!(await conversations.admit(key, PER_SENDER))) return no("too many from this sender today");
    if (!(await conversations.admit("intake:all", FOR_EVERYONE))) return no("too many new messages today");
  }

  const name = displayName(parsed.from?.name, from);
  const shown = text ? quote(text) : null;
  const asked = parsed.replyTo?.[0]?.address;
  const thread = await saveMessage(linear, config, {
    issueId,
    title: issueTitle(subject.replace(/^((re|fwd?|aw|wg)\s*:\s*)+/i, "")) || issueTitle(text) || "Email without a subject",
    email: from,
    name,
    subject,
    description: async (theirs) => {
      const files = await attach(linear, parsed.attachments);
      theirs.push(...files.shown.map((file) => file.replace(/^!/, "")));
      let missing = null;
      if (files.left.length || cut) {
        const what = [files.left.length ? `Left out: ${files.left.join(", ")}.` : null, cut ? "The text was cut short." : null]
          .filter(Boolean)
          .join(" ");
        const mailbox = inlineCode(config.replyTo);
        missing = `${what} ${(await forward()) ? `The full email was forwarded to ${mailbox}.` : "The full email could not be forwarded."}`;
      }
      return [
        shown,
        `Sent by email from ${name ? `${inlineCode(name)} at ` : ""}${inlineCode(from)} (not verified).`,
        asked && asked.toLowerCase() !== from.toLowerCase()
          ? `It asks for replies at ${inlineCode(asked)}. Replies from Linear go to ${inlineCode(from)}.`
          : null,
        ...files.shown,
        missing,
      ];
    },
    request: [shown, `Email (unverified): ${inlineCode(from)}`],
  });
  const headers = threading(parsed.messageId, parsed.references);
  // Only the reply's grouping depends on this.
  if (thread && headers) await conversations.remember(thread, headers).catch(() => console.error("Email threading was not saved"));
  return true;
}
