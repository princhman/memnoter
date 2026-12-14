import { fromBase64, toBase64 } from "@/lib/sync/protocol";

export interface LegacyConversion { name: string; base64: string; warnings: string[] }

/** Converts Word 97-2003 .doc and PowerPoint 97-2003 .ppt bytes with the converters desktop uses. */
export async function convertLegacyDocument(name: string, base64: string): Promise<LegacyConversion> {
  if (typeof name !== "string" || typeof base64 !== "string") throw new Error("convertLegacyDocument requires a name and file bytes");
  const bytes = fromBase64(base64);
  if (/\.doc$/i.test(name)) {
    const { convertDocToDocx } = await import("@/lib/doc-import");
    return { name: name.replace(/\.doc$/i, ".docx"), base64: toBase64(await convertDocToDocx(bytes)), warnings: [] };
  }
  if (/\.ppt$/i.test(name)) {
    const { convertPptToPptx } = await import("@/lib/ppt-import");
    const converted = await convertPptToPptx(bytes);
    return { name: name.replace(/\.ppt$/i, ".pptx"), base64: toBase64(converted.bytes), warnings: converted.warnings };
  }
  throw new Error("Only Word .doc and PowerPoint .ppt files need conversion");
}
