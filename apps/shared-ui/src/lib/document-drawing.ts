import { call } from "./backend";
import type { FileType } from "./content";

type Result = { draftId?: string | null; status: string; preview?: FileType };

let drawing = false;

/**
 * Opens the notes drawing sheet for a document and returns the drawing as a
 * PNG, ready for the editor's own image insert. Null when nothing was saved.
 */
export async function drawPicture(moduleId: string): Promise<File | null> {
  if (drawing) return null;
  drawing = true;
  try {
    const imageId = crypto.randomUUID();
    const result = await call<Result>("edit_drawing", { moduleId, imageId, sourceId: null });
    if (result.status !== "save" || !result.preview) return null;
    const file = await call<{ bytes: number[] }>("read_file", { moduleId, fileId: result.preview.id });
    await call("drawing_committed", { moduleId, imageId, draftId: result.draftId ?? null });
    return new File([new Uint8Array(file.bytes)], "drawing.png", { type: "image/png" });
  } finally { drawing = false; }
}
