import type { RefObject } from "react";
import type { DocxEditorRef } from "@stll/folio-react";

type Story = Parameters<NonNullable<ReturnType<DocxEditorRef["getEditor"]>>["replaceCanonicalStoryText"]>[0]["story"];

export function replaceWordText(editor: RefObject<DocxEditorRef | null>, intent: { from: number; to: number; text: string }) {
  const engine = editor.current?.getEditor();
  const view = editor.current?.getEditorRef()?.getActiveView();
  if (!engine || !view) return false;
  let story: Story | null = view === engine.getView() ? "main" : null;
  const header = view.dom.closest<HTMLElement>("[data-hf-r-id][data-hf-kind]");
  const kind = header?.dataset.hfKind, rId = header?.dataset.hfRId;
  if ((kind === "header" || kind === "footer") && rId) story = { kind, rId };
  const note = view.dom.closest<HTMLElement>("[data-note-kind][data-note-id]");
  const noteKind = note?.dataset.noteKind, id = Number(note?.dataset.noteId);
  if ((noteKind === "footnote" || noteKind === "endnote") && Number.isInteger(id)) story = { kind: noteKind, id };
  return story !== null && engine.replaceCanonicalStoryText({ view, story, intent });
}
