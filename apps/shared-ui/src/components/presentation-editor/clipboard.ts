import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { toast } from "sonner";
const slidesMime = "application/x-pptx-editor-slides+json";
const slidesText = "PowerPoint slides";
export function needsPresentationSlidePaste(data: DataTransfer) {
  return !data.types.includes(slidesMime) && data.getData("text/plain") === slidesText;
}
export async function presentationClipboard(editor: PptxEditorInstance, command: "copy" | "cut" | "paste", rail?: HTMLElement | null) {
  if (rail) rail.focus(); else editor.focus();
  if (command !== "paste") {
    let slides = "";
    const capture = (event: ClipboardEvent) => { slides = event.clipboardData?.getData(slidesMime) ?? ""; };
    window.addEventListener(command, capture);
    try { document.execCommand(command); } finally { window.removeEventListener(command, capture); }
    let pendingCut: readonly number[] | null = null;
    const before = JSON.stringify(editor.getDocumentHandle());
    if (!slides && rail) {
      const transfer = new DataTransfer();
      rail.dispatchEvent(new ClipboardEvent("copy", { clipboardData: transfer, bubbles: true, cancelable: true }));
      slides = transfer.getData(slidesMime);
      if (command === "cut") pendingCut = [...editor.snapshot().selectedSlides];
    }
    if (slides && typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ [`web ${slidesMime}`]: new Blob([slides], { type: slidesMime }), "text/plain": new Blob([slidesText], { type: "text/plain" }) })]);
        if (pendingCut && before === JSON.stringify(editor.getDocumentHandle())) editor.exec({ type: "deleteSlides", indices: pendingCut });
      } catch { toast.error("Use the keyboard clipboard shortcuts for these slides."); }
    }
    return;
  }
  if (document.execCommand(command)) return;
  const target = document.activeElement;
  const handle = JSON.stringify(editor.getDocumentHandle()); const slide = editor.snapshot().currentSlide;
  const data = new DataTransfer();
  try {
    for (const item of await navigator.clipboard.read()) for (const type of item.types) {
      const blob = await item.getType(type);
      if (type.startsWith("image/")) data.items.add(new File([blob], "Pasted image", { type }));
      else data.setData(type.replace(/^web /, ""), await blob.text());
    }
  } catch {
    try { data.setData("text/plain", await navigator.clipboard.readText()); }
    catch { toast.error("Paste is unavailable here. Use the keyboard paste shortcut."); return; }
  }
  if (!data.types.length) { toast.error("Use the keyboard paste shortcut to paste these slides."); return; }
  if (target?.isConnected && handle === JSON.stringify(editor.getDocumentHandle()) && slide === editor.snapshot().currentSlide) target.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
}
