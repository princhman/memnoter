import type { Editor } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

export function selectedTable(editor: Editor) {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth--) {
    if ($from.node(depth).type.name !== "table") continue;
    const dom = editor.view.nodeDOM($from.before(depth));
    return dom instanceof HTMLTableElement ? dom : dom instanceof HTMLElement ? dom.querySelector("table") : null;
  }
  return null;
}

export function fullWidthTable(table: HTMLTableElement | null) {
  return !table || table.getBoundingClientRect().width >= (table.parentElement?.clientWidth ?? 0) - 1;
}

export function alignTable(editor: Editor, value: "left" | "center" | "right", focus = true) {
  if (!editor.isEditable || fullWidthTable(selectedTable(editor))) return false;
  const history = yUndoPluginKey.getState(editor.state)?.undoManager;
  history?.stopCapturing();
  const chain = editor.chain();
  if (focus) chain.focus();
  const ran = chain.updateAttributes("table", { alignment: value === "left" ? null : value }).run();
  history?.stopCapturing();
  return ran;
}
