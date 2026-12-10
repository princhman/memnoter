import { convertPptToPptx, LegacyPptError } from "./vendor/index";
import type { PptConversionReply } from "./index";
self.onmessage = async ({ data }: MessageEvent<Uint8Array>) => {
  try {
    if (!(data instanceof Uint8Array) || data.length > 50 * 1024 * 1024) throw new Error("This presentation exceeds the 50 MB conversion limit.");
    const result = await convertPptToPptx(data);
    if (result.bytes.length > 200 * 1024 * 1024) throw new Error("The converted presentation is too large to open.");
    self.postMessage({ kind: "converted", bytes: result.bytes, warnings: ["Conversion does not keep speaker notes, animations, links or shadows. Embedded objects may become pictures.", ...result.warnings] } satisfies PptConversionReply, { transfer: [result.bytes.buffer] });
  } catch (error) {
    self.postMessage({ kind: "failed", message: error instanceof LegacyPptError ? error.message : "This presentation could not be converted. Save it as .pptx in PowerPoint or LibreOffice." } satisfies PptConversionReply);
  }
};
