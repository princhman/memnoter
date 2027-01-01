// Reading a stranger's email: what to ignore, and which of its text is new.

export interface Threading {
  inReplyTo: string;
  references: string[];
}

/** Why mail that no person sat down to write is left out, or null. */
export function automatic(envelopeFrom: string, headers: { get(name: string): string | null }, ownSenders: string[]) {
  const sender = envelopeFrom.trim().toLowerCase();
  const header = (name: string) => (headers.get(name) ?? "").trim().toLowerCase();
  if (!sender || sender === "<>" || /^(mailer-daemon|postmaster)@/.test(sender)) return "bounce";
  if (header("content-type").startsWith("multipart/report")) return "delivery report";
  if (header("auto-submitted") && header("auto-submitted") !== "no") return "auto-reply";
  if (header("x-autoreply") || header("x-autorespond")) return "auto-reply";
  if (/\b(bulk|list|junk|auto_reply)\b/.test(header("precedence"))) return "bulk or list mail";
  if (header("list-id")) return "mailing list";
  // Our own mail coming back would go round for ever.
  const from = header("from");
  if (ownSenders.some((own) => own && (sender === own || from.includes(`<${own}>`) || from === own))) return "our own mail";
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** For mail with no plain text. The result is only ever quoted. */
export function htmlToText(html: string) {
  const text = (part: string) =>
    part
      .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])\s*>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
        if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
        const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      });
  // Quoted history is marked like it is in plain text, so it is treated the same.
  const quoted = html.replace(/<blockquote\b[^>]*>([\s\S]*)<\/blockquote\s*>/gi, (_, inner: string) =>
    "\n" + text(inner).trim().split("\n").map((line) => `> ${line}`).join("\n") + "\n",
  );
  return text(quoted).replace(/\n{3,}/g, "\n\n").trim();
}

const ATTRIBUTION = /^On\b.+\bwrote:\s*$/;

/**
 * Drops the quoted copy of our own email from the end. Only when everything after
 * the "wrote:" line is quoted: text typed between or below the quotes is kept,
 * and so is history in any form not recognised here.
 */
export function newText(text: string) {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let at = 0; at < lines.length; at++) {
    const single = ATTRIBUTION.test(lines[at]);
    // Long attributions wrap onto a second line.
    const wrapped = !single && lines[at].startsWith("On ") && ATTRIBUTION.test(`${lines[at]} ${lines[at + 1] ?? ""}`);
    if (!single && !wrapped) continue;
    const rest = lines.slice(at + (wrapped ? 2 : 1));
    if (!rest.some((line) => line.startsWith(">")) || rest.some((line) => line.trim() && !line.startsWith(">"))) continue;
    const kept = lines.slice(0, at).join("\n").trim();
    if (kept) return kept;
  }
  return lines.join("\n").trim();
}

const MESSAGE_ID = /<[\x21-\x3b\x3d\x3f-\x7e]{1,250}>/g;

/** What our next email needs so it lands in the same conversation in their mail app. */
export function threading(messageId: string | undefined, references: string | undefined): Threading | null {
  const [own] = messageId?.match(MESSAGE_ID) ?? [];
  if (!own) return null;
  const earlier = (references?.match(MESSAGE_ID) ?? []).filter((id) => id !== own);
  const all = [...earlier, own];
  // Linear's and Cloudflare's header limit is 2048 bytes: keep the first and the latest.
  while (all.join(" ").length > 2000) all.splice(1, 1);
  return { inReplyTo: own, references: all };
}
