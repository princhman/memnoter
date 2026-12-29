import { LOAD_ORIGIN } from "./content";
import { Editor } from "@tiptap/core";
import { dueCountsKey, isModuleOpen, startCardSync } from "@/lib/card-sync";
import { isSchemaReadOnly } from "./guarded-collaboration";
import { noteExtensions } from "@/lib/editor-schema";
import { queryClient } from "@/lib/query-client";
import { enqueueNoteUpdate } from "@/lib/saves";

import type { WritePermit } from "@/lib/write-lifecycle";


// Loads a note into an editor that is never shown. That gives its card blocks
// ids exactly as opening the note would, and those ids are saved like any edit.
export function indexStoredCards(moduleId: string, doc: import("yjs").Doc, permit?: WritePermit) {
  return withStoredCardEditor(moduleId, doc, permit);
}

export async function withStoredCardEditor(moduleId: string, doc: import("yjs").Doc, permit?: WritePermit, edit?: (editor: Editor) => void) {
  if (isModuleOpen(moduleId)) {
    if (edit) throw new Error("Close the note before removing a flashcard.");
    return;
  }
  // A note opened meanwhile gives its blocks ids of its own; keep only those.
  const save = (update: Uint8Array, origin: unknown) => {
    if (origin !== LOAD_ORIGIN && !isModuleOpen(moduleId)) {
      enqueueNoteUpdate(doc, moduleId, Array.from(update));
    }
  };
  doc.on("update", save);

  let editor: Editor | undefined;
  try {
    await new Promise<void>((resolve) => {
      editor = new Editor({
        element: document.createElement("div"),
        editable: false,
        extensions: noteExtensions({ document: doc, onFirstRender: resolve }),
      });
    });
    if (isModuleOpen(moduleId) || isSchemaReadOnly(editor!)) {
      if (edit) throw new Error("This note cannot be edited right now.");
      return;
    }

    edit?.(editor!);
    const sync = startCardSync(editor!, moduleId, () => {
      void queryClient.invalidateQueries({ queryKey: dueCountsKey });
    }, permit, true);
    try {
      await sync.flush(permit);
    } finally {
      sync.stop();
    }
  } finally {
    editor?.destroy();
    doc.off("update", save);
  }
}

// Review shares the startup service's single backfill run.
export { backfillCards } from "@/lib/note-index";
