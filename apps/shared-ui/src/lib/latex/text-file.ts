export interface TextFile {
  encoding: "utf8" | "latin1";
  bom: boolean;
  text: string;
  cachedText: string;
  cachedBytes: Uint8Array;
  issue: string | null;
}
export const textPath = (path: string) => /\.(tex|bib|sty|cls|txt|json|csv)$/i.test(path);
export function decodeText(bytes: Uint8Array): TextFile {
  let text: string, encoding: TextFile["encoding"] = "utf8";
  try { text = new TextDecoder("utf-8", {fatal:true}).decode(bytes); }
  catch { encoding = "latin1"; text = new TextDecoder("latin1").decode(bytes); }
  const issue = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text) || encoding === "latin1" && bytes.some(byte => byte >= 128 && byte < 160) ? "This file contains binary or unsupported text. It is read-only; downloads keep the original bytes." : null;
  return { encoding, bom: encoding === "utf8" && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191, text, cachedText:text, cachedBytes:bytes, issue };
}
export function textBytes(file: TextFile, text: string) {
  if (text === file.cachedText) return file.cachedBytes;
  if (file.issue) throw new Error(file.issue);
  let bytes: Uint8Array;
  if (file.encoding === "latin1") {
    if ([...text].some(char => char.charCodeAt(0) > 255)) throw new Error("This file uses Latin-1. Remove characters outside Latin-1 before saving.");
    bytes = Uint8Array.from(text, char => char.charCodeAt(0));
  } else {
    const encoded = new TextEncoder().encode(text);
    bytes = file.bom ? new Uint8Array(encoded.length + 3) : encoded;
    if (file.bom) { bytes.set([239,187,191]); bytes.set(encoded,3); }
  }
  file.cachedText = text; file.cachedBytes = bytes; return bytes;
}
