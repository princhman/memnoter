// Reads and writes `.memink` handwriting documents. The layout matches
// `HandwritingArchive` in apps/ios/Sources/HandwritingDocument.swift:
//
//   "MNINK001" u32le(manifest) u32le(preview) manifest preview [images] pencilkit [trailer]
//
// Versions 1 (ink) and 2 (ink and images) hold authoritative PencilKit bytes;
// every released Apple build reads them. Version 3 makes the trailer's portable
// ink authoritative, with the PencilKit bytes kept only as the basis its
// indexed strokes refer to. Only desktops without PencilKit write it, and
// released Apple builds refuse it rather than drop its ink.
//
// The trailer is an optional portable copy of the ink. It is a protobuf field
// with an unused number, so PencilKit skips it, then a footer found from the end:
//
//   varint(tag) varint(n) deflate-raw(JSON) u32le(deflated length) "MNPORT01"
//
// JSON: {"version":1,"native":"<SHA-256 of the PencilKit bytes>","ink":PortableInk}.
// A copy whose hash doesn't match the PencilKit bytes before it is stale and ignored.
import { parseInk, type PaperStyle, type PortableInk } from "./portable-ink";

export type HandwritingLayout = "continuous" | "whiteboard";
export type HandwritingViewport = { x: number; y: number; zoom: number };
export type HandwritingImage = { id: string; frame: { x: number; y: number; width: number; height: number }; bytes: Uint8Array };
export type HandwritingFile = {
  version: number;
  layout: HandwritingLayout;
  paper: PaperStyle;
  origin: { x: number; y: number };
  viewport: HandwritingViewport | null;
  preview: Uint8Array;
  /** The image section, kept byte for byte. Empty when there are no images. */
  imageSection: Uint8Array;
  images: HandwritingImage[];
  /** PencilKit bytes, without the trailer. */
  native: Uint8Array;
  /** The current portable copy, or null if the file has none (or a stale one). */
  portable: PortableInk | null;
};

export const PORTABLE_VERSION = 3;
const MAGIC = new TextEncoder().encode("MNINK001");
const IMAGE_MAGIC = new TextEncoder().encode("MNIMAGE1");
const FOOTER = new TextEncoder().encode("MNPORT01");
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TAG = 4_000_001 * 8 + 2;
const HEADER_BYTES = 16;
export const MAX_BYTES = 50 * 1024 * 1024 - 29;
const MAX_MANIFEST_BYTES = 4096;
export const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_IMAGE_INDEX_BYTES = 64 * 1024;
const MAX_JSON_BYTES = 96 * 1024 * 1024;

const corrupt = () => new Error("This handwriting document is damaged.");
export class UnsupportedHandwritingVersion extends Error {
  constructor() { super("This handwriting document requires a newer version of Memnoter."); }
}

function startsWith(bytes: Uint8Array, prefix: ArrayLike<number>, at = 0) {
  if (bytes.length - at < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[at + i] !== prefix[i]) return false;
  return true;
}
const u32 = (bytes: Uint8Array, at: number) => new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
function u32Bytes(value: number) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value, true);
  return out;
}
function varint(value: number) {
  const out: number[] = [];
  do {
    let byte = value % 128;
    value = Math.floor(value / 128);
    if (value) byte |= 0x80;
    out.push(byte);
  } while (value);
  return Uint8Array.from(out);
}
function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit = Infinity) {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > limit) { void reader.cancel(); throw corrupt(); }
    chunks.push(value);
  }
  return concat(chunks);
}

async function sha256(bytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function encodeTrailer(native: Uint8Array, ink: PortableInk) {
  const json = new TextEncoder().encode(JSON.stringify({ version: 1, native: await sha256(native), ink }));
  const deflated = await transform(json, new CompressionStream("deflate-raw"));
  return concat([varint(TAG), varint(deflated.length + 12), deflated, u32Bytes(deflated.length), FOOTER]);
}

/** Splits the PencilKit bytes from a current portable trailer, if any. */
export async function splitTrailer(ink: Uint8Array): Promise<{ native: Uint8Array; portable: PortableInk | null }> {
  const none = { native: ink, portable: null };
  if (ink.length < 12 + FOOTER.length || !startsWith(ink, FOOTER, ink.length - FOOTER.length)) return none;
  const lengthAt = ink.length - 12;
  const deflatedLength = u32(ink, lengthAt);
  const header = concat([varint(TAG), varint(deflatedLength + 12)]);
  const payloadStart = lengthAt - deflatedLength;
  const start = payloadStart - header.length;
  if (!deflatedLength || start < 0 || !startsWith(ink, header, start)) return none;
  try {
    const json = await transform(ink.subarray(payloadStart, lengthAt), new DecompressionStream("deflate-raw"), MAX_JSON_BYTES);
    const payload: unknown = JSON.parse(new TextDecoder().decode(json));
    if (!payload || typeof payload !== "object" || !("version" in payload) || payload.version !== 1 || !("native" in payload) || !("ink" in payload)) return none;
    const native = ink.subarray(0, start);
    if (payload.native !== await sha256(native)) return none;
    // parseInk validates the strokes exactly as a note drawing's.
    const { portable } = parseInk({ version: 2, nativeData: "basis", width: 1, height: 1, portable: payload.ink });
    return { native, portable };
  } catch {
    return none;
  }
}

function readImages(bytes: Uint8Array, start: number, present: boolean) {
  if (startsWith(bytes, IMAGE_MAGIC, start) !== present) throw corrupt();
  if (!present) return { images: [], end: start };
  const indexStart = start + IMAGE_MAGIC.length + 4;
  if (indexStart >= bytes.length) throw corrupt();
  const length = u32(bytes, start + IMAGE_MAGIC.length);
  if (length < 1 || length > MAX_IMAGE_INDEX_BYTES || indexStart + length >= bytes.length) throw corrupt();
  const entries: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(indexStart, indexStart + length)));
  if (!Array.isArray(entries) || !entries.length) throw corrupt();
  let at = indexStart + length;
  const images = entries.map((entry: unknown): HandwritingImage => {
    // Swift encodes a CGRect as [[x, y], [width, height]].
    const e = entry as { id?: unknown; frame?: unknown; length?: unknown };
    const frame = e.frame as [[unknown, unknown], [unknown, unknown]] | undefined;
    const [[x, y] = [], [width, height] = []] = Array.isArray(frame) ? frame : [];
    if (typeof e.id !== "string" || !finite(x) || !finite(y) || !finite(width) || !finite(height)
      || !finite(e.length) || e.length < 1 || at + e.length >= bytes.length) throw corrupt();
    const image = { id: e.id, frame: { x, y, width, height }, bytes: bytes.subarray(at, at + e.length) };
    at += e.length;
    return image;
  });
  return { images, end: at };
}

export async function decodeHandwriting(bytes: Uint8Array): Promise<HandwritingFile> {
  if (bytes.length > MAX_BYTES) throw new Error("This handwriting document exceeds the 50 MB file limit.");
  if (bytes.length < HEADER_BYTES || !startsWith(bytes, MAGIC)) throw corrupt();
  const manifestLength = u32(bytes, 8), previewLength = u32(bytes, 12);
  if (manifestLength < 1 || manifestLength > MAX_MANIFEST_BYTES || previewLength > MAX_PREVIEW_BYTES) throw corrupt();
  const start = HEADER_BYTES + manifestLength + previewLength;
  if (start >= bytes.length) throw corrupt();
  const manifest = JSON.parse(new TextDecoder().decode(bytes.subarray(HEADER_BYTES, HEADER_BYTES + manifestLength))) as Record<string, unknown>;
  const { version, layout, paper, originX, originY } = manifest;
  if (version !== 1 && version !== 2 && version !== PORTABLE_VERSION) {
    if (finite(version)) throw new UnsupportedHandwritingVersion();
    throw corrupt();
  }
  if ((layout !== "continuous" && layout !== "whiteboard") || (paper !== "blank" && paper !== "lined" && paper !== "grid")
    || !finite(originX) || !finite(originY) || (layout === "continuous" && (originX !== 0 || originY !== 0))) throw corrupt();
  const v = manifest.viewport as Partial<HandwritingViewport> | null | undefined;
  const viewport = v && finite(v.x) && finite(v.y) && finite(v.zoom) && v.zoom > 0 ? { x: v.x, y: v.y, zoom: v.zoom } : null;
  const { images, end } = readImages(bytes, start, version === PORTABLE_VERSION ? startsWith(bytes, IMAGE_MAGIC, start) : version === 2);
  if (layout === "continuous" && images.some(image => image.frame.x < 0 || image.frame.y < 0)) throw corrupt();
  const { native, portable } = await splitTrailer(bytes.subarray(end));
  if (version === PORTABLE_VERSION && !portable) throw corrupt();
  return {
    version, layout, paper, origin: { x: originX, y: originY }, viewport,
    preview: bytes.slice(HEADER_BYTES + manifestLength, start),
    imageSection: bytes.slice(start, end), images: images.map(image => ({ ...image, bytes: image.bytes.slice() })),
    native: native.slice(), portable,
  };
}

/**
 * With `authority: "native"`, `native` must already hold every stroke in
 * `portable` (the Mac converts them first); otherwise the portable ink is
 * authoritative and the file is version 3.
 */
export async function encodeHandwriting(file: Pick<HandwritingFile, "layout" | "paper" | "origin" | "viewport" | "preview" | "imageSection" | "native" | "portable">,
  authority: "native" | "portable") {
  if (authority === "portable" && !file.portable) throw new Error("Portable ink is missing.");
  const version = authority === "portable" ? PORTABLE_VERSION : file.imageSection.length ? 2 : 1;
  const manifest = new TextEncoder().encode(JSON.stringify({
    version, layout: file.layout, paper: file.paper, originX: file.origin.x, originY: file.origin.y,
    ...(file.viewport && { viewport: file.viewport }),
  }));
  if (manifest.length > MAX_MANIFEST_BYTES) throw new Error("The handwriting settings are too large to save.");
  const preview = file.preview.length <= MAX_PREVIEW_BYTES && startsWith(file.preview, PNG) ? file.preview : new Uint8Array();
  let trailer = file.portable ? await encodeTrailer(file.native, file.portable) : new Uint8Array();
  const size = (trailerLength: number) => HEADER_BYTES + manifest.length + preview.length + file.imageSection.length + file.native.length + trailerLength;
  if (size(trailer.length) > MAX_BYTES) {
    // The native ink alone is a complete file; the portable copy is optional there.
    if (authority === "portable" || size(0) > MAX_BYTES) throw new Error("This handwriting document exceeds the 50 MB file limit. Undo recent edits or erase ink to save it.");
    trailer = new Uint8Array();
  }
  return concat([MAGIC, u32Bytes(manifest.length), u32Bytes(preview.length), manifest, preview, file.imageSection, file.native, trailer]);
}
