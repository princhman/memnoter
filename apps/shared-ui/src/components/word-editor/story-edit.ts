import type { RefObject } from "react";
import type { DocxEditorRef } from "@stll/folio-react";

type Story = Parameters<NonNullable<ReturnType<DocxEditorRef["getEditor"]>>["replaceCanonicalStoryText"]>[0]["story"];

type Editor = RefObject<DocxEditorRef | null>;
type Intent = { from: number; to: number; text: string };

function wordTextTarget(editor: Editor) {
  const engine = editor.current?.getEditor();
  const view = editor.current?.getEditorRef()?.getActiveView();
  if (!engine || !view) return null;
  let story: Story | null = view === engine.getView() ? "main" : null;
  const header = view.dom.closest<HTMLElement>("[data-hf-r-id][data-hf-kind]");
  const kind = header?.dataset.hfKind, rId = header?.dataset.hfRId;
  if ((kind === "header" || kind === "footer") && rId) story = { kind, rId };
  const note = view.dom.closest<HTMLElement>("[data-note-kind][data-note-id]");
  const noteKind = note?.dataset.noteKind, id = Number(note?.dataset.noteId);
  if ((noteKind === "footnote" || noteKind === "endnote") && Number.isInteger(id)) story = { kind: noteKind, id };
  return story === null ? null : { view, story, engine };
}

export function replaceWordText(editor: Editor, intent: Intent) {
  const target = wordTextTarget(editor);
  if (!target) return false;
  const { view, story, engine } = target;
  return engine.replaceCanonicalStoryText({ view, story, intent });
}

// The symbol picker takes focus. Keep the original story and selection even
// when the active editor changes while the dialog is open.
export function captureSymbolTarget(editor: Editor) {
  const target = wordTextTarget(editor);
  if (!target) return null;
  const { view, story, engine } = target;
  const { doc, selection: { from, to } } = view.state;
  return (text: string) => {
    if (view.isDestroyed || view.state.doc !== doc || editor.current?.getEditor() !== engine) return null;
    if (!engine.replaceCanonicalStoryText({ view, story, intent: { from, to, text } })) return null;
    return { view, end: from + text.length };
  };
}
