import type { DocxEditorRef } from "@stll/folio-react";
import { PAINTER_PAINTED_EVENT } from "@stll/folio-core/layout-painter/renderPage";
import { findCollapsedLineEdgeCaretTarget } from "@stll/folio-core/layout-bridge/dom/clickToPositionDom";
import { findHfPmSpans, findHfSlotForTarget, findHfSlotKindForTarget } from "@stll/folio-core/layout-bridge/dom/findHfPmSpans";
import { resolveHeaderFooterSelectionGeometry } from "@stll/folio-core/render-dom/HeaderFooterSelectionOverlay";

export function trackHeaderFooterCaret(host: HTMLElement, getEditor: () => DocxEditorRef | null) {
  const doc = host.ownerDocument;
  const caret = doc.createElement("div");
  caret.className = "word-hf-caret";
  caret.dataset.testid = "hf-caret";
  caret.setAttribute("aria-hidden", "true");
  let activePage: { pages: Element; number: number } | null = null;
  let frame = 0;

  function paint() {
    frame = 0;
    const pages = host.querySelector<HTMLElement>(".paged-editor--hf-editing");
    const editor = getEditor();
    const rId = doc.activeElement?.closest<HTMLElement>(".paged-editor__hidden-hf-pm [data-hf-r-id]")?.dataset.hfRId;
    const view = rId ? editor?.getEditorRef()?.getHfView(rId) : null;
    if (!pages || !editor || !rId || !view?.editable || !view.hasFocus() || !view.state.selection.empty) {
      caret.remove();
      if (!pages) activePage = null;
      return;
    }

    const kind = pages.classList.contains("paged-editor--editing-header") ? "header" : "footer";
    const matchingSlot = (element: Element) => {
      const slot = findHfSlotForTarget(element);
      return slot?.rId === rId && slot.kind === kind;
    };
    const slots = Array.from(pages.querySelectorAll(`.layout-page-${kind}, [data-hf-slot-kind="${kind}"]`)).filter(matchingSlot);
    const scrollRect = editor.getScrollRoot()?.getBoundingClientRect();
    const pointerPage = activePage?.pages === pages ? activePage.number : undefined;
    const slot = pointerPage
      ? slots.find(element => Number(element.closest(".layout-page")?.getAttribute("data-page-number")) === pointerPage)
      : slots.find(element => {
        const rect = element.getBoundingClientRect();
        return !scrollRect || (rect.bottom > scrollRect.top && rect.top < scrollRect.bottom);
      });
    const page = slot?.closest<HTMLElement>(".layout-page");
    if (!page) {
      caret.remove();
      return;
    }

    const from = view.state.selection.from;
    const zoom = editor.getZoom() || 1;
    // Folio paints line-edge spaces at zero font size. Use the same line-edge
    // geometry as its body caret so the adjacent run supplies top and height.
    const edge = findCollapsedLineEdgeCaretTarget(findHfPmSpans(page, kind, rId), from)?.geometry;
    const origin = pages.getBoundingClientRect();
    const geometry = edge
      ? { x: (edge.left - origin.left) / zoom, y: (edge.top - origin.top) / zoom, height: edge.height / zoom }
      : resolveHeaderFooterSelectionGeometry(pages, {
        rId, kind, from, to: from, pageNumber: Number(page.dataset.pageNumber),
      }, zoom).caret;
    if (!geometry) {
      caret.remove();
      return;
    }

    caret.style.left = `${geometry.x}px`;
    caret.style.top = `${geometry.y}px`;
    caret.style.height = `${geometry.height}px`;
    if (caret.parentElement !== pages) pages.append(caret);
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function selectPage(event: Event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const pages = target.closest(".paged-editor__pages");
    const page = target.closest<HTMLElement>(".layout-page");
    if (!pages || !page || !findHfSlotKindForTarget(target)) return;
    activePage = { pages, number: Number(page.dataset.pageNumber) };
    schedule();
  }

  host.addEventListener("pointerdown", selectPage, true);
  host.addEventListener("focusin", schedule);
  host.addEventListener("focusout", schedule);
  host.addEventListener(PAINTER_PAINTED_EVENT, schedule);
  host.addEventListener("scroll", schedule, true);
  doc.addEventListener("selectionchange", schedule);
  return () => {
    host.removeEventListener("pointerdown", selectPage, true);
    host.removeEventListener("focusin", schedule);
    host.removeEventListener("focusout", schedule);
    host.removeEventListener(PAINTER_PAINTED_EVENT, schedule);
    host.removeEventListener("scroll", schedule, true);
    doc.removeEventListener("selectionchange", schedule);
    cancelAnimationFrame(frame);
    caret.remove();
  };
}
