import { paintSlideshowSlide, type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { printDocument } from "@/lib/documents";
export async function printPresentation(editor: PptxEditorInstance) {
  if (!editor.finishOpening() || !editor.session) return;
  const snapshot = editor.snapshot();
  const height = 10 * snapshot.slideHeight / snapshot.slideWidth;
  const root = document.createElement("div"); root.id = "presentation-print";
  for (let index = 0; index < snapshot.slides.length; index++) {
    const svg = paintSlideshowSlide(document, editor.session, index);
    if (svg) { const page = document.createElement("section"); page.append(svg); root.append(page); }
  }
  const sheet = document.createElement("style");
  sheet.textContent = `#presentation-print { display:none } @media print { @page { size:10in ${height}in; margin:0 } body > *:not(#presentation-print) { display:none !important } #presentation-print { display:block } #presentation-print section { width:10in; height:${height}in; break-after:page } #presentation-print svg { display:block; width:100%; height:100%; print-color-adjust:exact; -webkit-print-color-adjust:exact } }`;
  const cleanup = () => { root.remove(); sheet.remove(); window.removeEventListener("afterprint", cleanup); };
  document.body.append(root); document.head.append(sheet); window.addEventListener("afterprint", cleanup, { once: true });
  await document.fonts.ready;
  try { await printDocument(); } catch (error) { cleanup(); throw error; }
}
