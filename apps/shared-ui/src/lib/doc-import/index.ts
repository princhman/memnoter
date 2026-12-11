import { DocImportError, MAX_DOC_BYTES, type DocImportErrorCode } from "./errors";
export { DocImportError, type DocImportErrorCode } from "./errors";

/** Converts offline in a disposable worker; the caller's bytes remain owned by the caller. */
export async function convertDocToDocx(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.byteLength > MAX_DOC_BYTES) throw new DocImportError("too-damaged");
  const { convertInWorker } = await import("./worker-client");
  return convertInWorker(bytes);
}

export type ConversionReply =
  | { kind: "converted"; bytes: Uint8Array }
  | { kind: "failed"; code: DocImportErrorCode };
