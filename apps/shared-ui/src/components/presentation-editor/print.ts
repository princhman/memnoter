import { paintSlideshowSlide, type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { printDocument } from "@/lib/documents";
export async function printPresentation(editor: PptxEditorInstance) {
  if (!editor.finishOpening() || !editor.session) return;
  editor.commitComposition();
  const snapshot = editor.snapshot();
  const height = 10 * snapshot.slideHeight / snapshot.slideWidth;
  const root = document.createElement("div"); root.id = "presentation-print";
  for (let index = 0; index < snapshot.slides.length; index++) {
    const svg = paintSlideshowSlide(document, editor.session, index);
    if (!svg) throw new Error("A slide could not be prepared for printing. Reopen the presentation and try again.");
    if (svg) { const page = document.createElement("section"); page.append(svg); root.append(page); }
  }
  const sheet = document.createElement("style");
  sheet.textContent = `#presentation-print { display:none } @media print { html, body { height:auto !important; max-height:none !important; overflow:visible !important; margin:0 !important } @page { size:10in ${height}in; margin:0 } body > *:not(#presentation-print) { display:none !important } #presentation-print { display:block; height:auto; overflow:visible } #presentation-print section { width:10in; height:calc(${height}in - 0.5px); break-after:page; break-inside:avoid } #presentation-print section:last-child { break-after:auto } #presentation-print svg { display:block; width:100%; height:100%; print-color-adjust:exact; -webkit-print-color-adjust:exact } }`;
  const cleanup = () => { root.remove(); sheet.remove(); window.removeEventListener("afterprint", cleanup); };
  document.body.append(root); document.head.append(sheet); window.addEventListener("afterprint", cleanup, { once: true });
  await document.fonts.ready;
  await Promise.all([...root.querySelectorAll("image")].map(node => new Promise<void>((resolve, reject) => { const image = new Image(); image.onload = () => resolve(); image.onerror = () => reject(new Error("A picture could not be prepared for printing.")); image.src = node.getAttribute("href") ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? ""; }))).catch(error => { cleanup(); throw error; });
  try { await printDocument(); } catch (error) { cleanup(); throw error; }
}
