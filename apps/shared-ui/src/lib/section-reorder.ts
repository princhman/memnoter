import type { Editor } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { encodeStateAsUpdate, encodeStateVector, UndoManager } from "yjs";
import { loadStoredNote } from "./note-index";
import { editorFragment, sidebarSectionsFromDoc } from "./sidebar-section-data";
import { NEWER_VERSION_MESSAGE } from "./schema-compatibility";
import { reorderSections } from "./section-order";
import { assertWritable } from "./write-lifecycle";
import { enqueueNoteUpdate, flushSaves, saveQueue } from "./saves";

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

export async function reorderSavedSidebarSection({ moduleId, headingId, anchorId, edge }: SectionReorder) {
  assertWritable();
  const doc = await loadStoredNote(moduleId);
  try {
    assertWritable();
    const snapshot = sidebarSectionsFromDoc(doc);
    if (snapshot.kind === "newer") throw new Error(NEWER_VERSION_MESSAGE);
    if (snapshot.kind === "incomplete") throw new Error("This note's sections could not be loaded.");
    if (![headingId, anchorId].every(id => snapshot.sections.some(section => section.key === id))) return;
    const legacyRows = new Set(snapshot.sections.filter(section => section.target.kind === "legacy-heading").map(section => section.key));
    const root = doc.getXmlFragment("default");
    const before = encodeStateVector(doc);
    if (!reorderSections(root, headingId, anchorId, edge, undefined, legacyRows)) return;
    const bytes = Array.from(encodeStateAsUpdate(doc, before));
    enqueueNoteUpdate(doc, moduleId, bytes);
    if (!await saveQueue.flushThrough(moduleId, bytes)) {
      throw new Error("The new order is waiting to save. Please retry saving before closing.");
    }
  } finally { doc.destroy(); }
}
