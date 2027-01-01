// One attribute holds the source/preview pair so concurrent Yjs updates cannot
// assemble a source from one revision and a preview from another.
export type DrawingReference = { version: 1; sourceId: string | null; previewId: string | null };

export function drawingReference(value: unknown): DrawingReference | null {
  if (!value || typeof value !== "object") return null;
  const ref = value as Record<string, unknown>;
  const id = (value: unknown) => value === null || (typeof value === "string" && value.length > 0);
  if (ref.version !== 1 || !id(ref.sourceId) || !id(ref.previewId) || (ref.sourceId === null) !== (ref.previewId === null)) return null;
  return { version: 1, sourceId: ref.sourceId as string | null, previewId: ref.previewId as string | null };
}

export function isImageAnnotation(fileId: unknown, drawing: DrawingReference | null) {
  return typeof fileId === "string" && !!drawing?.previewId && drawing.previewId !== fileId;
}

// Runtime ownership is independent of the saved version-1 image attribute.
export type DrawingOwner = { moduleId: string; answerId?: string; canvasId: string };

export function noteDrawingOwner(moduleId: string, imageId: string): DrawingOwner {
  return { moduleId, canvasId: imageId };
}
