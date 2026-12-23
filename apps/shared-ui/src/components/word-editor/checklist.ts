import type { DocxEditorRef } from "@stll/folio-react";
import { getCachedNumberingMap } from "@stll/folio-core/docx/numberingParser";
import { readModel } from "@stll/folio-core/types/documentModel";
import { expectParagraphAttrs } from "@stll/folio-core/prosemirror/attrs";
import { effectiveParagraphNumberingReference, paragraphNumberingFromAttrValue, paragraphNumberingSourcesFromBoundary } from "@stll/folio-core/prosemirror/numberingAttr";
import { checklistLevels } from "./toolbar/list-presets";
import { applyListPreset, withCanonicalCommand } from "@stll/folio-core/prosemirror/canonicalCommands";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";

export function connectChecklist(root: HTMLElement, current: () => DocxEditorRef | null, editable: () => boolean) {
  const listeners = new AbortController();
  const toggle = (event: MouseEvent | KeyboardEvent) => {
    if (!editable() || event instanceof MouseEvent && event.button !== 0 || !(event.target instanceof Element)) return;
    const marker = event.target.closest(".layout-list-marker");
    if (!marker || !["☐", "☑"].includes(marker.textContent?.trim() ?? "")) return;
    const id = marker.getAttribute("data-checklist-paragraph");
    const instance = current();
    const view = instance?.getEditorRef()?.getActiveView();
    if (!id || !view || view.composing || view.isDestroyed) return;
    const model = instance?.getEditor()?.getDocument();
    const definitions = model && readModel(model).package.numbering;
    if (!definitions) return;
    const map = getCachedNumberingMap(definitions);
    let target: { at: number; ilvl: number; checked: boolean } | undefined;
    view.state.doc.descendants((node, pos) => {
      if (target || node.type.name !== "paragraph" || node.attrs.paraId !== id) return;
      const { numPr, numPrFromStyle } = expectParagraphAttrs(node);
      const ref = effectiveParagraphNumberingReference(paragraphNumberingSourcesFromBoundary({ numPr, numPrFromStyle }));
      if (!ref) return;
      const ilvl = ref.ilvl ?? 0;
      const level = map.getLevel(ref.numId, ilvl);
      if (level?.numFmt !== "bullet" || level.lvlText !== marker.textContent?.trim()) return;
      target = { at: pos + 1, ilvl, checked: level.lvlText === "☑" };
    });
    if (!target) return;
    event.preventDefault(); event.stopPropagation();
    const { at, ilvl, checked } = target;
    const next = checked ? "☐" : "☑";
    // Reuse a complete checklist definition without editing other items or
    // growing numbering.xml on every toggle. Respect level overrides.
    const levels = checklistLevels(next);
    const existing = definitions.nums.find(({ numId }) => levels.every((_, index) => {
      const level = map.getLevel(numId, index);
      return level?.numFmt === "bullet" && level.lvlText === next;
    }));
    const numPr = existing && paragraphNumberingFromAttrValue({ kind: "reference", numId: existing.numId, ilvl });
    const command = numPr
      ? withCanonicalCommand(() => false, () => [{ type: "formatParagraph", at, patch: { numPr } }])
      : applyListPreset({ levels, items: [{ paraId: id, ilvl }] });
    if (executeEditorCommand(view, command)) view.focus();
  };
  root.addEventListener("mousedown", toggle, { capture: true, signal: listeners.signal });
  root.addEventListener("keydown", event => {
    if (event.key === " " || event.key === "Enter") toggle(event);
  }, { capture: true, signal: listeners.signal });
  return () => listeners.abort();
}
