import { convertLegacyDocToDocx, hasOle2Signature } from "./vendor/packages/doc2docx/src/index";
import { DocImportError, MAX_DOC_BYTES, MAX_DOCX_BYTES } from "./errors";
import type { ConversionReply } from "./index";

self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  let reply: ConversionReply;
  try {
    if (!(data instanceof Uint8Array) || data.byteLength > MAX_DOC_BYTES) throw new DocImportError("too-damaged");
    if (!hasOle2Signature(data)) throw new DocImportError("not-word");
    const { docx } = await convertLegacyDocToDocx(data);
    if (docx.byteLength > MAX_DOCX_BYTES) throw new DocImportError("too-damaged");
    self.postMessage({ kind: "converted", bytes: docx } satisfies ConversionReply, { transfer: [docx.buffer] });
    return;
  } catch (error) {
    let code: DocImportError["code"] = "too-damaged";
    if (error instanceof DocImportError) code = error.code;
    else if (error && typeof error === "object" && "code" in error) {
      if (error.code === "encrypted") code = "password-protected";
      else if (error.code === "unsupported_version") code = "pre-word-97";
      else if (error.code === "not_cfb" || error.code === "missing_stream" || error.code === "bad_fib") code = "not-word";
    }
    reply = { kind: "failed", code };
  }
  self.postMessage(reply);
};
