import type { Editor } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { UndoManager } from "yjs";
import { editorFragment } from "./sidebar-section-data";
import { reorderSections } from "./section-order";
import { assertWritable } from "./write-lifecycle";
import { flushSaves } from "./saves";

export type SectionReorder = { moduleId: string; headingId: string; anchorId: string; edge: "before" | "after" };

export async function reorderSidebarSection(
  move: SectionReorder, active: { moduleId: string; editor: Editor; isReady: boolean } | null,
) {
  if (active?.moduleId !== move.moduleId || active.editor.isDestroyed) return;
  if (!active.isReady || !active.editor.isEditable) throw new Error("This note is read-only.");
  assertWritable();
  const root = editorFragment(active.editor.state);
  const undo: unknown = yUndoPluginKey.getState(active.editor.state)?.undoManager;
  if (!root || !(undo instanceof UndoManager)) return;
  if (reorderSections(root, move.headingId, move.anchorId, move.edge, undo) && !await flushSaves()) {
    throw new Error("The new order is waiting to save. Please retry saving before closing.");
  }
}
