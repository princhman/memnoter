export type PptConversionReply = { kind: "converted"; bytes: Uint8Array; warnings: string[] } | { kind: "failed"; message: string };
export async function convertPptToPptx(bytes: Uint8Array): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  if (bytes.length > 50 * 1024 * 1024) throw new Error("This presentation exceeds the 50 MB conversion limit.");
  const { convertInWorker } = await import("./worker-client");
  return convertInWorker(bytes);
}
