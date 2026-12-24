// A drawing placed in a Word, slide or LaTeX document carries its own ink: the
// drawing sheet's source JSON, compressed in an iTXt chunk of the PNG. Word,
// PowerPoint and TeX keep picture bytes as they are, so the picture stays
// editable wherever the document goes, with no file beside it.

const KEYWORD = "memnoter-ink";
const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array) {
  let c = 0xffffffff;
  for (const byte of bytes) c = table[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());
}
const isPng = (bytes: Uint8Array) => bytes.length > 8 && SIGNATURE.every((byte, index) => bytes[index] === byte);

type Chunk = { type: string; start: number; end: number; data: Uint8Array };
function* chunks(png: Uint8Array): Generator<Chunk> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 12 <= png.length;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const end = at + 12 + length;
    if (end > png.length) return;
    yield { type, start: at, end, data: png.subarray(at + 8, at + 8 + length) };
    at = end;
  }
}
const isInk = (chunk: Chunk) => chunk.type === "iTXt" && new TextDecoder().decode(chunk.data.subarray(0, KEYWORD.length + 1)) === `${KEYWORD}\0`;

/** The drawing's ink JSON, or null for a picture that was not drawn in the drawing sheet. */
export async function drawingInk(png: Uint8Array): Promise<Uint8Array | null> {
  if (!isPng(png)) return null;
  for (const chunk of chunks(png)) {
    if (!isInk(chunk)) continue;
    // keyword\0, compression flag, method, language\0, translated keyword\0, text
    let at = KEYWORD.length + 3;
    at = chunk.data.indexOf(0, at) + 1;
    at = chunk.data.indexOf(0, at) + 1;
    if (!at || chunk.data[KEYWORD.length + 1] !== 1) return null;
    try { return await transform(chunk.data.subarray(at), new DecompressionStream("deflate")); }
    catch { return null; }
  }
  return null;
}

/** The PNG with `ink` as its drawing source, replacing any it had. */
export async function withDrawingInk(png: Uint8Array, ink: Uint8Array): Promise<Uint8Array> {
  if (!isPng(png)) throw new Error("A drawing must be a PNG");
  const encoder = new TextEncoder();
  const compressed = await transform(ink, new CompressionStream("deflate"));
  const header = encoder.encode(`${KEYWORD}\0`);
  const data = new Uint8Array(header.length + 4 + compressed.length);
  data.set(header);
  data.set([1, 0, 0, 0], header.length);
  data.set(compressed, header.length + 4);
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(encoder.encode("iTXt"), 4);
  chunk.set(data, 8);
  view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  const parts: Uint8Array[] = [png.subarray(0, 8)];
  for (const part of chunks(png)) {
    if (part.type === "IEND") parts.push(chunk);
    if (!isInk(part)) parts.push(png.subarray(part.start, part.end));
  }
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}
