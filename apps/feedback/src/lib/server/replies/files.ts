// Files in either direction: what the team attaches in Linear, and what people
// attach to their answers.

/** Cloudflare allows 25 MiB a message and base64 adds a third, so this leaves room. */
export const MAX_SENT_BYTES = 17 * 1024 * 1024;
export const MAX_SENT_FILES = 32;

const UPLOADS_HOST = "uploads.linear.app";

/** Why a comment cannot be sent, as a sentence for the team. */
export class Unsendable extends Error {}

export function isLinearUpload(href: string) {
  try {
    const url = new URL(href);
    return url.protocol === "https:" && url.hostname === UPLOADS_HOST && !url.port && !url.username && !url.password;
  } catch {
    return false;
  }
}

const starts = (bytes: Uint8Array, text: string, at = 0) =>
  [...text].every((character, index) => bytes[at + index] === character.charCodeAt(0));

/** The type a file's first bytes say it is, among those worth accepting. */
export function sniff(bytes: Uint8Array) {
  if (starts(bytes, "\x89PNG")) return "image/png";
  if (starts(bytes, "\xff\xd8\xff")) return "image/jpeg";
  if (starts(bytes, "GIF8")) return "image/gif";
  if (starts(bytes, "RIFF") && starts(bytes, "WEBP", 8)) return "image/webp";
  if (starts(bytes, "%PDF-")) return "application/pdf";
  if (starts(bytes, "\x1aE\xdf\xa3")) return "video/webm";
  if (starts(bytes, "ftyp", 4)) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (/^(heic|heix|mif1|msf1|hevc)/.test(brand)) return "image/heic";
    return brand.startsWith("qt") ? "video/quicktime" : "video/mp4";
  }
  return null;
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "text/plain": "txt",
};

/** A name that is safe in a mail header and in Markdown. */
export function fileName(name: string, type: string) {
  const safe = Array.from(name.replace(/[\u0000-\u001f\u007f\\/:*?"<>|`\[\]()]+/g, " ").replace(/\s+/g, " ").trim())
    .slice(-100)
    .join("");
  const extension = EXTENSIONS[type];
  if (/\.[A-Za-z0-9]{1,8}$/.test(safe) || !extension) return safe || "file";
  return `${safe || "file"}.${extension}`;
}

/** Shown inside the email by the common mail apps; anything else is only attached. */
export const showsInline = (type: string) => /^image\/(png|jpeg|gif|webp)$/.test(type);

export interface Attachment {
  content: ArrayBuffer;
  filename: string;
  type: string;
  disposition: "attachment" | "inline";
  contentId?: string;
}

/** Fetches one of Linear's files with the workspace token, following no redirect. */
export type FetchUpload = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

/** Asks for a file, following redirects only within Linear's upload host. Null when it leads elsewhere. */
export async function openUpload(url: string, fetchUpload: FetchUpload, init?: Parameters<FetchUpload>[1]) {
  let next = url;
  for (let hop = 0; ; hop++) {
    const response = await fetchUpload(next, init);
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("Location");
    next = location ? new URL(location, next).href : "";
    // The token and the file stay with Linear's own upload host.
    if (hop >= 3 || !isLinearUpload(next)) return null;
  }
}

async function download(url: string, name: string, limit: number, fetchUpload: FetchUpload) {
  const failed = () => new Unsendable(`Not sent: ${name} could not be fetched from Linear. Reply again to retry.`);
  const tooLarge = () => new Unsendable(`Not sent: the files are larger than ${MAX_SENT_BYTES / 1024 / 1024} MB together.`);
  try {
    const response = await openUpload(url, fetchUpload);
    if (!response) throw new Unsendable(`Not sent: ${name} is not stored where it can safely be fetched from.`);
    if (!response.ok) throw failed();
    if (Number(response.headers.get("Content-Length") ?? 0) > limit) throw tooLarge();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of (response.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
      if (size > limit) throw tooLarge();
      chunks.push(chunk);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, at);
      at += chunk.length;
    }
    return { bytes, type: (response.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase() };
  } catch (error) {
    throw error instanceof Unsendable ? error : failed();
  }
}

/** Every file or none: a reply that refers to a missing one is not sent. */
export async function fetchUploads(wanted: { url: string; name: string }[], fetchUpload: FetchUpload) {
  if (wanted.length > MAX_SENT_FILES) throw new Unsendable(`Not sent: more than ${MAX_SENT_FILES} files.`);
  const files = new Map<string, Attachment>();
  let total = 0;
  for (const [index, { url, name }] of wanted.entries()) {
    const { bytes, type } = await download(url, name, MAX_SENT_BYTES - total, fetchUpload);
    total += bytes.length;
    const actual = sniff(bytes) ?? (type || "application/octet-stream");
    files.set(url, {
      content: bytes.buffer,
      filename: fileName(name, actual),
      type: actual,
      disposition: showsInline(actual) ? "inline" : "attachment",
      ...(showsInline(actual) ? { contentId: `file${index + 1}` } : {}),
    });
  }
  return files;
}
