import { type PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { paintSlide } from "@pptx-editor.dev/core/output";
import { relTarget } from "@pptx-editor.dev/core/store";
import { printDocument } from "@/lib/documents";
export async function printPresentation(editor: PptxEditorInstance, { includeHidden = false } = {}) {
  if (!editor.finishOpening() || !editor.session) return;
  editor.commitComposition();
  const session = editor.session;
  if (!await session.picturesReady(undefined, { timeoutMs: 30_000 })) throw new Error("Pictures are still being prepared or could not be opened. Wait a moment and try printing again.");
  if (editor.session !== session) throw new Error("The presentation changed while preparing to print. Try again.");
  const snapshot = editor.snapshot();
  const indices = snapshot.slides.flatMap((slide, index) => includeHidden || !slide.hidden ? [index] : []);
  if (!indices.length) throw new Error("All slides are hidden. Choose Print including hidden slides to print them.");
  const height = 10 * snapshot.slideHeight / snapshot.slideWidth;
  const root = document.createElement("div"); root.id = "presentation-print";
  const urls = new Map<string, string>();
  const imageUrl = (part: string, id: string) => {
    const target = relTarget(session.store.package, part, id);
    if (!target) return;
    const existing = urls.get(target); if (existing) return existing;
    const picture = session.picture(target); if (!picture) return;
    const url = URL.createObjectURL(new Blob([picture.bytes.slice().buffer], { type: picture.mime }));
    urls.set(target, url); return url;
  };
  const paint = (index: number) => {
    const layout = session.layout(index);
    return layout ? paintSlide(document, layout, { images: imageUrl, imageSize: session.imageSize, idPrefix: `pptx-print-${index}-`, hitTargets: false }) : null;
  };
  const releasePictures = () => { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); };
  try {
    for (const index of indices) {
      const svg = paint(index);
      if (!svg) throw new Error("A slide could not be prepared for printing. Reopen the presentation and try again.");
      const page = document.createElement("section"); page.append(svg); root.append(page);
    }
    // Raster decoders (including TIFF) finish asynchronously too. Repaint the
    // print copy at source resolution until all its placeholders have resolved.
    const deadline = performance.now() + 30_000;
    while (root.querySelector("[data-pptx-picture-pending]")) {
      if (performance.now() >= deadline || editor.session !== session) throw new Error("A picture could not be prepared for printing. Wait a moment and try again.");
      await new Promise(resolve => setTimeout(resolve, 50));
      for (let index = 0; index < root.children.length; index++) {
        const svg = paint(indices[index]);
        if (svg) root.children[index].replaceChildren(svg);
      }
    }
    const sheet = document.createElement("style");
    sheet.textContent = `#presentation-print { display:none } @media print { html, body { height:auto !important; max-height:none !important; overflow:visible !important; margin:0 !important } @page { size:10in ${height}in; margin:0 } body > *:not(#presentation-print) { display:none !important } #presentation-print { display:block; height:auto; overflow:visible } #presentation-print section { width:10in; height:calc(${height}in - 0.5px); break-after:page; break-inside:avoid } #presentation-print section:last-child { break-after:auto } #presentation-print svg { display:block; width:100%; height:100%; print-color-adjust:exact; -webkit-print-color-adjust:exact } }`;
    const cleanup = () => { releasePictures(); root.remove(); sheet.remove(); window.removeEventListener("afterprint", cleanup); };
    document.body.append(root); document.head.append(sheet); window.addEventListener("afterprint", cleanup, { once: true });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const ready = async () => {
      await document.fonts.ready;
      await Promise.all([...root.querySelectorAll("image")].map(node => new Promise<void>((resolve, reject) => { const image = new Image(); image.onload = () => resolve(); image.onerror = () => reject(new Error("A picture could not be prepared for printing.")); image.src = node.getAttribute("href") ?? node.getAttributeNS("http://www.w3.org/1999/xlink", "href") ?? ""; })));
    };
    try {
      await Promise.race([ready(), new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error("Pictures took too long to prepare for printing. Try again.")), 30_000); })]);
      if (editor.session !== session) throw new Error("The presentation changed while preparing to print. Try again.");
      await printDocument({ width: 960, height: height * 96, pages: indices.length });
    } catch (error) { cleanup(); throw error; }
    finally { clearTimeout(timeout); }
  } catch (error) { releasePictures(); throw error; }
}
