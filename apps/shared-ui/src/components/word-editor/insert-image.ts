import { toast } from "sonner";
import type { EditorView } from "@tiptap/pm/view";
import { TextSelection } from "@tiptap/pm/state";
import { paintedStartSelector } from "@stll/folio-core/utils/paintedPositions";

// Use the painted paragraph's column or cell, rather than a Letter-page constant.
export function availableImageWidth(view: EditorView) {
  const host = view.dom.closest<HTMLElement>(".word-editor");
  const { $from } = view.state.selection;
  const paragraph = host?.querySelector<HTMLElement>(`.layout-page ${paintedStartSelector($from.before($from.depth))}`);
  return paragraph?.clientWidth || paragraph?.closest<HTMLElement>(".layout-table-cell-content")?.clientWidth ||
    host?.querySelector<HTMLElement>(".layout-page-content")?.clientWidth || 624;
}

async function readImage(file: File) {
  const src = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("Unable to read image"));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

export async function insertImageFiles(view: EditorView, files: readonly File[], replaceAt?: number) {
  const { doc, selection } = view.state;
  const images: HTMLImageElement[] = [];
  // Decode in order to bound memory and keep valid siblings of a broken file.
  for (const file of files) {
    try { images.push(await readImage(file)); }
    catch { toast.error(`Could not read image “${file.name}”`); }
    if (view.isDestroyed) return;
  }
  if (!images.length) return;
  if (!view.editable || doc !== view.state.doc || !selection.eq(view.state.selection)) {
    toast.error("The document changed. Insert the images again.");
    return;
  }
  if (replaceAt !== undefined) {
    const node = view.state.doc.nodeAt(replaceAt);
    if (node?.type.name !== "image") return;
    view.dispatch(view.state.tr.setNodeMarkup(replaceAt, undefined, { ...node.attrs, src: images[0].src, rId: undefined }));
  } else {
    const limit = availableImageWidth(view);
    const html = images.map(image => {
      const width = Math.min(limit, image.naturalWidth);
      const height = image.naturalHeight * width / image.naturalWidth;
      return `<img src="${image.src}" width="${width}" height="${height}" />`;
    }).join("");
    if (!view.pasteHTML(html)) toast.error("Could not insert images");
  }
  view.focus();
}

const insertions = new WeakMap<HTMLElement, AbortController>();

export function connectImageInsertion(view: EditorView) {
  const host = view.dom.closest<HTMLElement>(".word-editor");
  if (!host) return;
  insertions.get(host)?.abort();
  const controller = new AbortController();
  insertions.set(host, controller);
  const insert = (event: ClipboardEvent | DragEvent) => {
    const transfer = event instanceof ClipboardEvent ? event.clipboardData : event.dataTransfer;
    const files = Array.from(transfer?.files ?? []).filter(file => file.type.startsWith("image/"));
    if (!files.length || !view.editable || view.isDestroyed) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event instanceof DragEvent) {
      const target = document.elementsFromPoint(event.clientX, event.clientY)
        .map(element => element.closest<HTMLElement>("[data-pm-start]"))
        .find(element => element !== null);
      const position = Number(target?.dataset.pmStart);
      if (Number.isInteger(position) && position >= 0 && position <= view.state.doc.content.size) {
        view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(position))));
      }
    }
    void insertImageFiles(view, files);
  };
  host.addEventListener("paste", insert, { capture: true, signal: controller.signal });
  host.addEventListener("drop", insert, { capture: true, signal: controller.signal });
  host.addEventListener("dragover", event => {
    if (Array.from(event.dataTransfer?.types ?? []).includes("Files")) event.preventDefault();
  }, { signal: controller.signal });
}
