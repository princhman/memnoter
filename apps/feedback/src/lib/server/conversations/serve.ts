// One of a conversation's files, fetched with the workspace's token and passed
// on. Linear's address for it never leaves the server.
import { RequestError } from "../http";
import { openUpload, type FetchUpload } from "../replies/files";
import type { SharedFile } from "./view";

// Shown in place; anything else is only saved.
const INLINE = /^(image|video)\//;
const LONGEST_DOWNLOAD_MS = 10 * 60_000;

/** A single byte range of a file this long: its bounds, null when it cannot be met, or nothing to do. */
function wanted(range: string | null, length: number) {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(range ?? "");
  if (!parts || (!parts[1] && !parts[2])) return undefined;
  const start = parts[1] ? Number(parts[1]) : Math.max(0, length - Number(parts[2]));
  const end = parts[1] && parts[2] ? Math.min(Number(parts[2]), length - 1) : length - 1;
  return start <= end && start < length ? { start, end } : null;
}

/** `count` bytes from `start`, reading past what comes before and stopping after. */
function slice(body: ReadableStream<Uint8Array>, start: number, count: number) {
  const reader = body.getReader();
  let skip = start;
  let left = count;
  const part = new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return controller.close();
        if (skip >= value.length) {
          skip -= value.length;
          continue;
        }
        const chunk = value.subarray(skip, skip + left);
        skip = 0;
        left -= chunk.length;
        controller.enqueue(chunk);
        if (!left) {
          controller.close();
          reader.cancel().catch(() => {});
        }
        return;
      }
    },
    cancel: () => reader.cancel(),
  });
  // Workers states a streamed body's length only when the stream carries it.
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> })
    .FixedLengthStream;
  if (!Fixed) return part;
  const channel = new Fixed(count);
  part.pipeTo(channel.writable).catch(() => {});
  return channel.readable;
}

export async function serveFile(file: SharedFile, request: Request, fetchUpload: FetchUpload) {
  const range = request.headers.get("Range");
  const upload = await openUpload(file.source, fetchUpload, {
    // Compressed, the length would not be the file's.
    headers: { "Accept-Encoding": "identity", ...(range ? { Range: range } : {}) },
    signal: AbortSignal.timeout(LONGEST_DOWNLOAD_MS),
  });
  if (!upload || (!upload.ok && upload.status !== 416) || !upload.body) {
    throw new RequestError(503, "The file could not be fetched. Try again shortly.");
  }

  const headers = new Headers({
    "Content-Type": file.type,
    "Content-Disposition": `${INLINE.test(file.type) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
    // Compressed on the way out, a text file would lose its length.
    "Cache-Control": "private, no-store, no-transform",
    "Accept-Ranges": "bytes",
  });
  let status = upload.status;
  let body = upload.body as ReadableStream<Uint8Array>;
  const length = upload.headers.get("Content-Length");
  const contentRange = upload.headers.get("Content-Range");
  if (contentRange) headers.set("Content-Range", contentRange);
  if (length) headers.set("Content-Length", length);

  // Where Linear sends the whole file regardless, the part is cut out here.
  const part = status === 200 && length ? wanted(range, Number(length)) : undefined;
  if (part === null) {
    body.cancel().catch(() => {});
    headers.delete("Content-Length");
    headers.set("Content-Range", `bytes */${length}`);
    return new Response(null, { status: 416, headers });
  }
  if (part) {
    const count = part.end - part.start + 1;
    headers.set("Content-Range", `bytes ${part.start}-${part.end}/${length}`);
    headers.set("Content-Length", String(count));
    body = slice(body, part.start, count);
    status = 206;
  }
  return new Response(body as unknown as BodyInit, { status, headers });
}
