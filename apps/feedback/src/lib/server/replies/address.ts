// Which thread an email from someone belongs to. Each reply sent carries a signed
// mark in References, which mail apps copy into the answer. Emails sent before
// that answer to an address that names the thread instead. Neither can be
// guessed, and neither says anything about the person.
import type { Config } from "../config";
import { hmac, secretsMatch } from "../identity";
import type { Threading } from "./mail";

const signature = (config: Config, threadId: string) => hmac(config.identitySecret, "reply-address", threadId).slice(0, 20);

/** The thread this signed pair was made for, or null. */
function signed(config: Config, hex: string, given: string) {
  const threadId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
  return secretsMatch(given, signature(config, threadId)) ? threadId : null;
}

/** "forged" is an old thread address whose signature does not hold. */
export type Recipient = { kind: "thread"; threadId: string } | { kind: "forged" } | { kind: "other" };

export function readRecipient(config: Config, address: string): Recipient {
  if (!config.replyInbox) return { kind: "other" };
  const [name, domain] = config.replyInbox.split("@");
  const to = address.trim().toLowerCase();
  if (!to.startsWith(`${name}+`) || !to.endsWith(`@${domain}`)) return { kind: "other" };
  const found = /^([0-9a-f]{32})\.([0-9a-f]{20})$/.exec(to.slice(name.length + 1, -domain.length - 1));
  const threadId = found && signed(config, found[1], found[2]);
  return threadId ? { kind: "thread", threadId } : { kind: "forged" };
}

const MARK = /<thread\.([0-9a-f]{32})\.([0-9a-f]{20})@[^<>\s]{1,253}>/gi;
// The sender fills these headers, so only this much of each end is searched.
const SEARCHED = 16_000;

/** The thread named by the last genuine mark in an answer's headers, or null. */
export function markedThread(config: Config, headers: { get(name: string): string | null }) {
  for (const name of ["references", "in-reply-to"]) {
    let value = headers.get(name) ?? "";
    if (value.length > 2 * SEARCHED) value = `${value.slice(0, SEARCHED)} ${value.slice(-SEARCHED)}`;
    let found: string | null = null;
    for (const [, hex, given] of value.matchAll(MARK)) found = signed(config, hex.toLowerCase(), given.toLowerCase()) ?? found;
    if (found) return found;
  }
  return null;
}

/** The headers that name an email's thread and keep it in their conversation. */
export function replyHeaders(config: Config, threadId: string, answered: Threading | null) {
  // Theirs may carry our marks, even another thread's: only this one's goes out.
  const references = (answered?.references ?? []).filter((id) => !id.startsWith("<thread."));
  if (config.answerAddress) {
    const domain = config.answerAddress.split("@")[1];
    references.unshift(`<thread.${threadId.replaceAll("-", "")}.${signature(config, threadId)}@${domain}>`);
  }
  // Providers refuse a header over 2048 bytes: keep the first, which is the mark, and the latest.
  while (references.join(" ").length > 2000 && references.length > 2) references.splice(1, 1);
  if (!references.length) return undefined;
  return { ...(answered ? { "In-Reply-To": answered.inReplyTo } : {}), References: references.join(" ") };
}
