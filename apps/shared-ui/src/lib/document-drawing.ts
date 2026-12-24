import { call } from "./backend";
import type { FileType } from "./content";
import { drawingInk, withDrawingInk } from "./drawing-png";

type Result = { draftId?: string | null; status: string; source?: FileType; preview?: FileType };

let drawing = false;
const read = async (moduleId: string, fileId: string) =>
  new Uint8Array((await call<{ bytes: number[] }>("read_file", { moduleId, fileId })).bytes);

/**
 * Opens the notes drawing sheet for a document: blank, or on the ink of an
 * earlier drawing. Resolves to the drawing as a PNG that carries its ink, so it
 * can be opened again later; null when nothing was saved. The sheet works on
 * module files, as it does for notes; the document keeps only the PNG.
 */
export async function drawPicture(moduleId: string, ink?: Uint8Array | null): Promise<File | null> {
  if (drawing) return null;
  drawing = true;
  try {
    const sourceId = ink ? (await call<FileType>("save_file", { moduleId, bytes: Array.from(ink), mimeType: "application/vnd.memnoter.drawing+json" })).id : null;
    const imageId = crypto.randomUUID();
    const result = await call<Result>("edit_drawing", { moduleId, imageId, sourceId });
    if (result.status !== "save" || !result.preview || !result.source) return null;
    const [preview, source] = await Promise.all([read(moduleId, result.preview.id), read(moduleId, result.source.id)]);
    await call("drawing_committed", { moduleId, imageId, draftId: result.draftId ?? null });
    return new File([await withDrawingInk(preview, source) as BlobPart], "drawing.png", { type: "image/png" });
  } finally { drawing = false; }
}

/** The ink of a picture made in the drawing sheet, or null for any other picture. */
export async function pictureInk(picture: Blob | Uint8Array) {
  return drawingInk(picture instanceof Uint8Array ? picture : new Uint8Array(await picture.arrayBuffer()));
}
