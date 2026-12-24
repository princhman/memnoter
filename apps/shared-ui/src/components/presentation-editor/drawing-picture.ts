import JSZip from "jszip";
import { toast } from "sonner";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { pictureInk } from "@/lib/document-drawing";

// A drawing on a slide is a picture whose PNG carries its ink. Its name
// (p:cNvPr/@name, shown in PowerPoint's Selection Pane) marks it and tells it
// apart from other drawings, so its picture part can be found in the deck.
const PREFIX = "Memnoter drawing ";

/** The node id of the selected drawing, if one picture that is a drawing is selected. */
export function selectedDrawing(snapshot: EditorSnapshot) {
  const { selection } = snapshot;
  if (selection.kind !== "shapes" || selection.nodeIds.length !== 1) return null;
  const shape = snapshot.shapes?.find(item => item.nodeId === selection.nodeIds[0]);
  return shape?.kind === "picture" && shape.name.startsWith(PREFIX) ? shape : null;
}

/** Inserts a drawn PNG on the current slide and names it as a drawing. */
export async function insertSlideDrawing(editor: PptxEditorInstance, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const bitmap = await createImageBitmap(file);
  try {
    if (!editor.exec({ type: "insertImage", bytes, mime: "image/png", width: bitmap.width, height: bitmap.height }).ok) return;
  } finally { bitmap.close(); }
  const { selection } = editor.snapshot();
  if (selection.kind === "shapes" && selection.nodeIds.length === 1) editor.exec({ type: "renameShape", nodeId: selection.nodeIds[0], name: PREFIX + crypto.randomUUID().slice(0, 8) });
  editor.focus();
}

async function pictureBytes(editor: PptxEditorInstance, name: string) {
  const saved = editor.save();
  if (!saved) return null;
  const zip = await JSZip.loadAsync(saved);
  const quoted = name.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  for (const path of Object.keys(zip.files).filter(path => /^ppt\/slides\/slide\d+\.xml$/.test(path))) {
    const xml = await zip.file(path)!.async("string");
    const at = xml.indexOf(`name="${quoted}"`);
    if (at < 0) continue;
    const embed = /r:embed="([^"]+)"/.exec(xml.slice(at, xml.indexOf("</p:pic>", at)))?.[1];
    const rels = await zip.file(path.replace(/slides\/(slide\d+\.xml)$/, "slides/_rels/$1.rels"))?.async("string");
    const target = rels && new RegExp(`Id="${embed}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${embed}"`).exec(rels);
    const href = target?.[1] ?? target?.[2];
    if (!href) return null;
    return zip.file(new URL(href, `https://deck/${path}`).pathname.slice(1))?.async("uint8array") ?? null;
  }
  return null;
}

/** Reopens the selected drawing in the drawing sheet and swaps in the result. */
export async function editSlideDrawing(editor: PptxEditorInstance, draw: (ink: Uint8Array) => Promise<File | null>) {
  const before = editor.snapshot();
  const shape = selectedDrawing(before);
  if (!shape) return;
  const bytes = await pictureBytes(editor, shape.name).catch(() => null);
  const ink = bytes && await pictureInk(bytes);
  if (!ink) { toast.error("This drawing has no ink to edit"); return; }
  const file = await draw(ink);
  if (!file) return;
  // The sheet took focus; select the drawing again, if it is still on the slide.
  if (selectedDrawing(editor.snapshot())?.nodeId !== shape.nodeId && editor.snapshot().currentSlide === before.currentSlide) editor.setSelection(before.selection);
  if (selectedDrawing(editor.snapshot())?.nodeId !== shape.nodeId) { toast.error("Select the drawing again to update it."); return; }
  const bitmap = await createImageBitmap(file);
  try {
    const frame = editor.snapshot().geometry;
    if (!editor.exec({ type: "replaceImage", bytes: new Uint8Array(await file.arrayBuffer()), mime: "image/png", width: bitmap.width, height: bitmap.height }).ok) return;
    // The drawing's height changes with its ink: keep its width and top, as notes do.
    if (frame) editor.exec({ type: "setTransform", nodeId: shape.nodeId, x: frame.x, y: frame.y, cx: frame.cx, cy: Math.round(frame.cx * bitmap.height / bitmap.width), rot: frame.rot });
  } finally { bitmap.close(); }
  editor.focus();
}
