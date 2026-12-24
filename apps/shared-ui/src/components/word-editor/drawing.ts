import type { Node } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { toast } from "sonner";
import { pictureInk } from "@/lib/document-drawing";
import type { RefObject } from "react";
import type { DocxEditorRef } from "@stll/folio-react";
import { useDrawPicture } from "@/components/document-drawing";
import { insertImageFiles } from "./insert-image";
import { selectedWordImage } from "./image-selection";

// A drawing is an ordinary picture whose PNG carries its ink. Its Word name
// (wp:docPr/@name, shown in Word's Selection Pane) marks it for the menus.
const NAME = "Memnoter drawing";
export const isWordDrawing = (node: Node | null | undefined) => node?.type.name === "image" && node.attrs.docPrName === NAME;

/** Inserts a drawn PNG at the caret, as a picture marked as a drawing. */
export async function insertWordDrawing(view: EditorView, file: File) {
  const from = view.state.selection.from;
  await insertImageFiles(view, [file]);
  if (view.isDestroyed) return;
  const to = view.state.selection.from;
  const tr = view.state.tr;
  view.state.doc.nodesBetween(from, Math.max(from, to), (node, pos) => {
    if (node.type.name === "image" && !node.attrs.docPrName) tr.setNodeMarkup(pos, undefined, { ...node.attrs, docPrName: NAME });
  });
  if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
}

async function dataUrl(file: File) {
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Unable to read the drawing"));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

/** Reopens the drawing at `pos` in the drawing sheet and puts the result in its place, at its width. */
export async function editWordDrawing(view: EditorView, pos: number, draw: (ink: Uint8Array) => Promise<File | null>) {
  const node = view.state.doc.nodeAt(pos);
  if (!isWordDrawing(node) || typeof node?.attrs.src !== "string") return;
  let ink: Uint8Array | null = null;
  try { ink = await pictureInk(await (await fetch(node.attrs.src)).blob()); } catch { /* reported below */ }
  if (!ink) { toast.error("This drawing has no ink to edit"); return; }
  const file = await draw(ink);
  if (!file || view.isDestroyed) return;
  const image = await dataUrl(file);
  const current = view.state.doc.nodeAt(pos);
  if (current !== node) { toast.error("The document changed. Edit the drawing again."); return; }
  const width = node.attrs.width ?? image.naturalWidth;
  view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, src: image.src, rId: undefined, preview: undefined, width, height: image.naturalHeight * width / image.naturalWidth }));
  view.focus();
}

/** "Edit drawing" for the selected picture, when drawing is available. */
export function useEditWordDrawing(editor: RefObject<DocxEditorRef | null>) {
  const draw = useDrawPicture();
  if (!draw) return undefined;
  return () => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    const selection = selectedWordImage(view?.state.selection);
    if (view && selection) void editWordDrawing(view, selection.from, draw);
  };
}
