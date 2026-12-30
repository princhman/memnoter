// What a person's email holds: its new text and the files worth keeping.
import { createHash } from "node:crypto";
import PostalMime, { type Email } from "postal-mime";
import type { Linear } from "../linear/request";
import { uploadToLinear } from "../linear/upload";
import { inlineCode } from "../markdown";
import { fileName, sniff } from "./files";
import { htmlToText } from "./mail";

export const MAX_ANSWER_FILES = 10;
export const MAX_ANSWER_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_TEXT = 20_000;

export async function parse(raw: unknown) {
  return PostalMime.parse(new Uint8Array(await new Response(raw as BodyInit).arrayBuffer()));
}

export const bodyText = (parsed: Email) => (parsed.text?.trim() ? parsed.text : htmlToText(parsed.html ?? "")).trim();

/** The same each time a message is delivered, even without a Message-ID. */
export const messageKey = (parsed: Email) =>
  parsed.messageId ||
  createHash("sha256")
    .update([parsed.from?.address, parsed.date, parsed.subject, parsed.text, parsed.html].join("\0"))
    .digest("hex");

/** Only the kinds of file someone would send to show a problem. */
function accepted(name: string, bytes: Uint8Array) {
  const type = sniff(bytes);
  if (type) return type;
  return /\.(txt|log|csv|json|md)$/i.test(name) && !bytes.includes(0) ? "text/plain" : null;
}

export async function attach(linear: Linear, attachments: Email["attachments"]) {
  const shown: string[] = [];
  const left: string[] = [];
  for (const file of attachments) {
    // A signature on the message is not something they chose to attach.
    if (/^application\/(x-)?(pgp|pkcs7)-signature$/.test(file.mimeType)) continue;
    const bytes = new Uint8Array(
      typeof file.content === "string" ? new TextEncoder().encode(file.content) : (file.content as ArrayBuffer),
    );
    const type = accepted(file.filename ?? "", bytes);
    const name = fileName(file.filename ?? "file", type ?? "");
    const reason = !type
      ? "this kind of file is not accepted"
      : shown.length >= MAX_ANSWER_FILES
        ? `only ${MAX_ANSWER_FILES} files are taken`
        : !bytes.length || bytes.length > MAX_ANSWER_FILE_BYTES
          ? `it is empty or over ${MAX_ANSWER_FILE_BYTES / 1024 / 1024} MB`
          : null;
    if (reason) {
      left.push(`${inlineCode(name)} (${reason})`);
      continue;
    }
    const url = await uploadToLinear(linear, { name, type: type!, size: bytes.length, body: bytes });
    shown.push(`${type!.startsWith("image/") ? "!" : ""}[${name}](${url})`);
  }
  return { shown, left };
}
