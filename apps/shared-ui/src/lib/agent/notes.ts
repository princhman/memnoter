// Reads and edits notes through the editor schema and the normal save path:
// the live editor when the note is open, a hidden one otherwise.
import { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { ySyncPluginKey, yUndoPluginKey, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { isModuleOpen } from "../card-sync.ts";
import { LOAD_ORIGIN } from "../content.ts";
import { isNoteFromNewerVersion, noteExtensions, noteSchema } from "../editor-schema.ts";
import { isSchemaReadOnly } from "../guarded-collaboration.ts";
import { loadStoredNote, refreshDerived } from "../note-index.ts";
import { enqueueNoteUpdate, noteSaveCheckpoint } from "../saves.ts";
import { writeOperation } from "../write-lifecycle.ts";
import { planNoteEdit, type NoteOperation } from "./note-blocks.ts";

export type LiveNote = { moduleId: string; editor: Editor; isReady: boolean };
export type NoteHost = { liveNote(): LiveNote | null };

export function openEditor(host: NoteHost, moduleId: string) {
  const live = host.liveNote();
  return live?.moduleId === moduleId && live.isReady && !live.editor.isDestroyed ? live.editor : undefined;
}

function binding(editor: Editor): Y.XmlFragment {
  const fragment = ySyncPluginKey.getState(editor.state)?.binding?.type;
  if (!fragment) throw new Error("The note is still loading.");
  return fragment;
}

/** The note as it is now, including edits not yet saved. */
export async function readNote<T>(host: NoteHost, moduleId: string, read: (doc: Node, fragment: Y.XmlFragment, yDoc: Y.Doc) => T): Promise<T> {
  const editor = openEditor(host, moduleId);
  if (editor) {
    const fragment = binding(editor);
    return read(editor.state.doc, fragment, fragment.doc!);
  }
  const yDoc = await loadStoredNote(moduleId);
  try {
    const fragment = yDoc.getXmlFragment("default");
    // Converting drops what this build does not know, from this copy only.
    return read(yXmlFragmentToProseMirrorRootNode(fragment, noteSchema()), fragment, yDoc);
  } finally { yDoc.destroy(); }
}

const NEWER = "This note was edited by a newer version of Memnoter, so it is read only.";

function editOpen(editor: Editor, operation: NoteOperation) {
  if (!editor.isEditable || isSchemaReadOnly(editor)) throw new Error("The note is read only right now.");
  const tr = editor.state.tr;
  const summary = planNoteEdit(tr, binding(editor), operation);
  if (!tr.docChanged) return "Nothing changed.";
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  // Its own undo step, apart from whatever the user typed around it. No focus
  // or scrollIntoView, so the caret and reading position stay.
  undo?.stopCapturing();
  const before = editor.state.doc;
  editor.view.dispatch(tr);
  undo?.stopCapturing();
  if (editor.state.doc === before) throw new Error("The note refused the change. Leave section focus and try again.");
  return summary;
}

async function editClosed(moduleId: string, operation: NoteOperation) {
  return writeOperation(async permit => {
    if (isModuleOpen(moduleId)) throw new Error("The note is open elsewhere. Open it in the main view and try again.");
    const yDoc = await loadStoredNote(moduleId);
    let editor: Editor | undefined;
    try {
      // Editing would delete what this build does not know.
      if (isNoteFromNewerVersion(yDoc)) throw new Error(NEWER);
      const updates: Uint8Array[] = [];
      yDoc.on("update", (update: Uint8Array, origin: unknown) => { if (origin !== LOAD_ORIGIN) updates.push(update); });
      await new Promise<void>(resolve => {
        editor = new Editor({ element: document.createElement("div"), extensions: noteExtensions({ document: yDoc, onFirstRender: resolve }) });
      });
      if (isSchemaReadOnly(editor!)) throw new Error(NEWER);
      const summary = editOpen(editor!, operation);
      // Opened meanwhile: that editor owns the note now.
      if (isModuleOpen(moduleId)) throw new Error("The note was opened while editing. Try again.");
      for (const update of updates) enqueueNoteUpdate(yDoc, moduleId, Array.from(update));
      if (updates.length && !await noteSaveCheckpoint(yDoc, moduleId).whenSaved()) throw new Error("The change could not be saved yet. Memnoter keeps retrying.");
      await refreshDerived(moduleId, permit);
      return summary;
    } finally {
      editor?.destroy();
      yDoc.destroy();
    }
  });
}

export async function editNote(host: NoteHost, moduleId: string, operation: NoteOperation) {
  const editor = openEditor(host, moduleId);
  return editor ? editOpen(editor, operation) : editClosed(moduleId, operation);
}
