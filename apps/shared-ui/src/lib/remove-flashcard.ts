import { Doc } from "yjs";
import { withStoredCardEditor } from "./card-backfill";
import { extractCards } from "./cards";
import { applySavedContent, readNoteContent } from "./content";
import { convertCardToText } from "./convert-card";
import { flushSaves } from "./saves";
import { writeOperation } from "./write-lifecycle";

export function removeFlashcard({ moduleId, id }: { moduleId: string; id: string }) {
  return writeOperation(async permit => {
    await flushSaves();
    const doc = new Doc();
    try {
      applySavedContent(doc, await readNoteContent(moduleId));
      if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Wait for the note to finish syncing.");
      await withStoredCardEditor(moduleId, doc, permit, editor => {
        const { state } = editor;
        const card = extractCards(state.doc).find(item => item.id === id);
        let position: number | undefined;
        if (card) state.doc.descendants((node, pos) => {
          if (position !== undefined) return false;
          if (card.kind === "occlusion" ? node.attrs.imageId === card.blockId : node.attrs.cardId === card.blockId) {
            position = node.isTextblock ? pos + 1 : pos;
          }
        });
        const edit = position !== undefined && convertCardToText(state, position);
        if (!edit || extractCards(edit.doc).some(item => item.id === id)) {
          throw new Error("Could not find this flashcard in the note. Open the note to check it.");
        }
        editor.view.dispatch(edit);
      });
    } finally {
      doc.destroy();
    }
  });
}
