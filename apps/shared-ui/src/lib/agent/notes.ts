// Reads and edits notes through the editor schema and the normal save path:
// the live editor when the note is open, a hidden one otherwise.
import { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { ySyncPluginKey, yUndoPluginKey, yXmlFragmentToProseMirrorRootNode } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { isModuleOpen } from "../card-sync.ts";
import { extractCards, type ExtractedCard } from "../cards.ts";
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

/** What an edit costs: the cards that stop existing, and how many words go. */
export type NoteEffect = { cards: ExtractedCard[]; words: number };

const words = (doc: Node) => doc.textBetween(0, doc.content.size, "\n", " ").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Runs the real edit on the editor's state without dispatching it, so card
// syntax, id rules and lines that join or break a card are all the real ones.
function prepare(editor: Editor, operation: NoteOperation) {
  const before = editor.state.doc;
  const tr = editor.state.tr;
  const summary = planNoteEdit(tr, binding(editor), operation);
  const after = tr.docChanged ? editor.state.applyTransaction(tr).state.doc : before;
  const kept = new Set(extractCards(after).map(card => card.id));
  const left = new Map<string, number>();
  for (const word of words(after)) left.set(word, (left.get(word) ?? 0) + 1);
  const gone = words(before).filter(word => {
    const count = left.get(word);
    if (count) left.set(word, count - 1);
    return !count;
  }).length;
  const effect: NoteEffect = { cards: extractCards(before).filter(card => !kept.has(card.id)), words: gone };
  return { tr, summary, effect };
}

/** Throws to refuse an edit that would cost more than what was agreed to. */
export type EditCheck = (effect: NoteEffect) => void;

function editOpen(editor: Editor, operation: NoteOperation, check?: EditCheck) {
  if (!editor.isEditable || isSchemaReadOnly(editor)) throw new Error("The note is read only right now.");
  const { tr, summary, effect } = prepare(editor, operation);
  check?.(effect);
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

// A hidden editor over the stored note.
async function withStoredNote<T>(moduleId: string, use: (editor: Editor, yDoc: Y.Doc) => T | Promise<T>): Promise<T> {
  const yDoc = await loadStoredNote(moduleId);
  let editor: Editor | undefined;
  try {
    // Editing would delete what this build does not know.
    if (isNoteFromNewerVersion(yDoc)) throw new Error(NEWER);
    await new Promise<void>(resolve => {
      editor = new Editor({ element: document.createElement("div"), extensions: noteExtensions({ document: yDoc, onFirstRender: resolve }) });
    });
    if (isSchemaReadOnly(editor!)) throw new Error(NEWER);
    return await use(editor!, yDoc);
  } finally {
    editor?.destroy();
    yDoc.destroy();
  }
}

/** What the edit would cost, changing nothing. */
export async function previewNoteEdit(host: NoteHost, moduleId: string, operation: NoteOperation) {
  const editor = openEditor(host, moduleId);
  return editor ? prepare(editor, operation).effect : withStoredNote(moduleId, stored => prepare(stored, operation).effect);
}

async function editClosed(moduleId: string, operation: NoteOperation, check?: EditCheck) {
  return writeOperation(async permit => {
    if (isModuleOpen(moduleId)) throw new Error("The note is open elsewhere. Open it in the main view and try again.");
    return withStoredNote(moduleId, async (editor, yDoc) => {
      const updates: Uint8Array[] = [];
      yDoc.on("update", (update: Uint8Array, origin: unknown) => { if (origin !== LOAD_ORIGIN) updates.push(update); });
      const summary = editOpen(editor, operation, check);
      // Opened meanwhile: that editor owns the note now.
      if (isModuleOpen(moduleId)) throw new Error("The note was opened while editing. Try again.");
      for (const update of updates) enqueueNoteUpdate(yDoc, moduleId, Array.from(update));
      if (updates.length && !await noteSaveCheckpoint(yDoc, moduleId).whenSaved()) throw new Error("The change could not be saved yet. Memnoter keeps retrying.");
      await refreshDerived(moduleId, permit);
      return summary;
    });
  });
}

export async function editNote(host: NoteHost, moduleId: string, operation: NoteOperation, check?: EditCheck) {
  const editor = openEditor(host, moduleId);
  return editor ? editOpen(editor, operation, check) : editClosed(moduleId, operation, check);
}
