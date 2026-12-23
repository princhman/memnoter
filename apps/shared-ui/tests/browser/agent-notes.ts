// The agent's note edits against an open editor and a stored note, driven by
// tests/agent-notes.test.mjs.
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { noteExtensions } from "@/lib/editor-schema";
import { listBlocks } from "@/lib/agent/note-blocks";
import { editNote, readNote, type NoteHost } from "@/lib/agent/notes";
import "@/App.css";

const content = `
  <h1>Vectors</h1>
  <p>A vector has length and direction.</p>
  <p>Basis :: A spanning independent set</p>
  <img src="memnoter://asset/diagram.png">
  <p>Last line</p>`;

function make(document_: Y.Doc) {
  const element = document.createElement("div");
  document.getElementById("editor")!.append(element);
  return new Editor({ element, extensions: noteExtensions({ document: document_ }) });
}

const openDoc = new Y.Doc();
const editor = make(openDoc);
const host: NoteHost = { liveNote: () => ({ moduleId: "open", editor, isReady: true }) };

editor.on("create", () => {
  editor.commands.setContent(content);
  // What a saved note looks like, for the closed one.
  const stored = window as unknown as { stored: { state: number[]; updates: { id: number; bytes: number[] }[] } };
  stored.stored = { state: Array.from(Y.encodeStateAsUpdate(openDoc)), updates: [] };
  editor.commands.setTextSelection(3);
  Object.assign(window, {
    editor,
    ready: true,
    refs: (moduleId: string) => readNote(host, moduleId, (doc, fragment) => listBlocks(doc, fragment).map(block => ({ ref: block.ref, type: block.node.type.name, text: block.node.textContent }))),
    edit: (moduleId: string, operation: Parameters<typeof editNote>[2]) => editNote(host, moduleId, operation),
    json: (moduleId: string) => readNote(host, moduleId, doc => doc.toJSON()),
  });
});
