import type { DocxEditorRef } from "@stll/folio-react";
import { withCanonicalCommand } from "@stll/folio-core/prosemirror/canonicalCommands";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";

export function connectChecklist(root: HTMLElement, current: () => DocxEditorRef | null, editable: () => boolean) {
  const listeners = new AbortController();
  const toggle = (event: MouseEvent | KeyboardEvent) => {
    if (!editable() || event instanceof MouseEvent && event.button !== 0 || !(event.target instanceof Element)) return;
    const marker = event.target.closest(".layout-list-marker");
    if (!marker || !["☐", "☑"].includes(marker.textContent?.trim() ?? "")) return;
    const id = marker.getAttribute("data-checklist-paragraph");
    const view = current()?.getEditorRef()?.getActiveView();
    if (!id || !view) return;
    let at: number | undefined;
    view.state.doc.descendants((node, pos) => {
      if (node.type.name === "paragraph" && node.attrs.paraId === id) at = pos + 1;
    });
    if (at === undefined) return;
    event.preventDefault(); event.stopPropagation();
    const position = at;
    executeEditorCommand(view, withCanonicalCommand(() => false, () => [{ type: "toggleChecklistItem", at: position }]));
    view.focus();
  };
  root.addEventListener("mousedown", toggle, { capture: true, signal: listeners.signal });
  root.addEventListener("keydown", event => {
    if (event.key === " " || event.key === "Enter") toggle(event);
  }, { capture: true, signal: listeners.signal });
  return () => listeners.abort();
}
