import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { drawingReference, type DrawingOwner } from "../lib/drawing";

// Local publication can reach the editor before its file index catches up.
const localPreviews = new Set<string>();

export function isLocallyPublishedPreview(previewId: string) {
  return localPreviews.has(previewId);
}

function findDrawing(editor: Editor, imageId: string, backgroundFileId?: string) {
  const matches: { node: Node; pos: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (["image", "inlineImage"].includes(node.type.name) && node.attrs.imageId === imageId
      && (backgroundFileId ? node.attrs.fileId === backgroundFileId : drawingReference(node.attrs.drawing))) matches.push({ node, pos });
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function beginDrawing(editor: Editor, imageId: unknown, position = editor.state.selection.to) {
  if (typeof imageId !== "string" || !imageId) throw new Error("Drawing identity is required");
  let exists = false;
  editor.state.doc.descendants(node => { if (node.attrs.imageId === imageId && drawingReference(node.attrs.drawing)) exists = true; });
  if (exists) return true;
  return editor.commands.insertContentAt(position, [
    { type: "image", attrs: { imageId, alt: "Drawing", drawing: { version: 1, sourceId: null, previewId: null } } },
    { type: "paragraph" },
  ]);
}

export function commitDrawing(editor: Editor, args: Record<string, unknown>, background?: { fileId: string; width?: number; height?: number }) {
  const { imageId, sourceId, previewId, expectedSourceId } = args;
  if (typeof imageId !== "string" || typeof sourceId !== "string" || !sourceId || typeof previewId !== "string" || !previewId || !(expectedSourceId === null || typeof expectedSourceId === "string")) throw new Error("Invalid drawing revision");
  const target = findDrawing(editor, imageId, background?.fileId);
  if (!target) throw new Error("This drawing was removed or its identity changed. Save a copy to keep your work.");
  const { node, pos } = target;
  const current = drawingReference(node.attrs.drawing);
  if (current?.sourceId === sourceId && current.previewId === previewId) return true;
  if ((current?.sourceId ?? null) !== expectedSourceId) throw new Error("This drawing changed on another device. Save a copy to keep both versions.");
  localPreviews.add(previewId);
  if (localPreviews.size > 128) {
    const oldest = localPreviews.values().next().value;
    if (oldest !== undefined) localPreviews.delete(oldest);
  }
  editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, {
    ...node.attrs, fileId: background?.fileId ?? previewId, src: null, masks: [],
    width: node.attrs.width ?? background?.width ?? null,
    height: node.attrs.height ?? (background?.width && background.height
      ? Math.round((node.attrs.width ?? background.width) * background.height / background.width) : null),
    annotationVersion: background ? 1 : null,
    drawing: { version: 1, sourceId, previewId },
  }));
  return true;
}

export function discardEmptyDrawing(editor: Editor, imageId: unknown) {
  if (typeof imageId !== "string") throw new Error("Drawing identity is required");
  const target = findDrawing(editor, imageId);
  if (!target || drawingReference(target.node.attrs.drawing)?.sourceId !== null) return false;
  const { node, pos } = target;
  editor.view.dispatch(editor.state.tr.delete(pos, pos + node.nodeSize));
  return true;
}

// Note-specific reference publication. Other hosts can publish the same session
// result against answer/canvas ownership without depending on ProseMirror.
export function noteDrawingPersistence(editor: Editor, owner: DrawingOwner) {
  if (owner.answerId !== undefined) throw new Error("An answer canvas is not a note drawing");
  return {
    publish(revision: { sourceId: string; previewId: string; expectedSourceId: string | null; asCopy: boolean }) {
      let exists = false;
      editor.state.doc.descendants(node => {
        if (node.attrs.imageId === owner.canvasId && drawingReference(node.attrs.drawing)) exists = true;
      });
      const makingCopy = revision.asCopy || !exists;
      const imageId = makingCopy ? crypto.randomUUID() : owner.canvasId;
      if (makingCopy) beginDrawing(editor, imageId);
      commitDrawing(editor, { ...revision, imageId, expectedSourceId: makingCopy ? null : revision.expectedSourceId });
      return imageId;
    },
  };
}
