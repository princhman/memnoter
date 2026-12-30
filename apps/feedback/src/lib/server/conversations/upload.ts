// A file for a reply, taken before the reply. It goes straight on to Linear and
// waits there, unseen, until a reply names it.
import { randomUUID } from "node:crypto";
import type { Config } from "../config";
import { RequestError } from "../http";
import { isUuid } from "../identity";
import type { Linear } from "../linear/request";
import { uploadToLinear } from "../linear/upload";
import { fileName, sniff } from "../replies/files";
import { discard, passThrough, peek, type Reader } from "../upload-stream";
import type { DeviceStore } from "./store";
import { TYPES } from "./view";

const MB = 1024 * 1024;
export const MAX_FILE_MB = 20;

const wrongKind = () => new RequestError(415, "Attach an image, an MP4, MOV or WebM video, a PDF or a plain text file.");
const tooLarge = (config: Config) =>
  new RequestError(413, `Videos must be ${config.maxVideoMb} MB or smaller, and images, PDFs and text files ${MAX_FILE_MB} MB.`);

/** The largest body worth reading, whatever it turns out to be. */
export const largestFile = (config: Config) => Math.max(config.maxVideoMb, MAX_FILE_MB) * MB;

/** Plain text has no signature: it is UTF-8 with no control characters, all the way through. */
function textCheck() {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  return (chunk: Uint8Array, last: boolean) => {
    let text;
    try {
      text = decoder.decode(chunk, { stream: !last });
    } catch {
      throw wrongKind();
    }
    if (/[\x00-\x08\x0e-\x1f]/.test(text)) throw wrongKind();
  };
}

/** Their name for it, made safe, ending in what the bytes are. The app reads the type from it. */
function storedName(name: string, type: string) {
  const safe = fileName(name, type);
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(safe)?.[1].toLowerCase() ?? "";
  return TYPES[extension] === type ? safe : fileName(`${safe}.${Object.keys(TYPES).find((key) => TYPES[key] === type)}`, type);
}

/** A refused upload is still read, or its sender may see a network error instead of the reason. */
export async function drain(config: Config, request: Request) {
  if (request.method !== "PUT" || !request.body || request.body.locked) return;
  await discard(request.body.getReader(), largestFile(config));
}

export async function receiveFile(
  { config, linear, store }: { config: Config; linear: Linear; store: DeviceStore },
  { conversation, device }: { conversation: string; device: string },
  { fileId, name, request }: { fileId: string; name: string; request: Request },
) {
  if (!isUuid(fileId)) throw new RequestError(400, "The file is missing its id.");
  const length = request.headers.get("Content-Length");
  if (length === null) throw new RequestError(411, "The size of the file is missing.");
  const size = Number(length);
  if (!/^\d+$/.test(length) || size === 0 || !request.body) throw new RequestError(400, "The file is empty.");
  if (size > largestFile(config)) throw tooLarge(config);

  const id = fileId.toLowerCase();
  const holder = randomUUID();
  const reservation = await store.reserve(conversation, device, { id, size }, holder);
  if (reservation === "done") return;
  if (reservation === "busy") throw new RequestError(503, "This file is already uploading. Try again shortly.");
  if (reservation === "full") throw new RequestError(429, "That is a lot of files for one day. Try again tomorrow.");

  const reader: Reader = request.body.getReader();
  try {
    const { chunks, head } = await peek(reader, 4096);
    const signed = sniff(head);
    const type = signed ?? "text/plain";
    if (size > (type.startsWith("video/") ? config.maxVideoMb : MAX_FILE_MB) * MB) throw tooLarge(config);
    const inspect = signed ? undefined : textCheck();
    // The start is checked before Linear is asked for anywhere to put it.
    if (!signed) textCheck()(head, false);

    const stored = storedName(name, type);
    const cutShort = () => new RequestError(400, "The file did not arrive complete. Try again.");
    const url = await uploadToLinear(linear, {
      name: stored,
      type,
      size,
      body: passThrough(reader, chunks, size, { cutShort, alive: () => store.renew(conversation, device, id, holder), inspect }),
    });
    await store.finish(conversation, device, id, holder, { name: stored, type, url });
  } catch (error) {
    await store.release(conversation, device, id, holder);
    throw error;
  } finally {
    await discard(reader, size);
  }
}
