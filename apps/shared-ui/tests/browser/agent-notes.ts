// The agent's note edits against an open editor and a stored note, driven by
// tests/agent-notes.test.mjs.
import { Editor } from "@tiptap/core";
import * as Y from "yjs";
import { noteExtensions } from "@/lib/editor-schema";
import { listBlocks, parseMarkdown } from "@/lib/agent/note-blocks";
import { editNote, readNote, type NoteHost } from "@/lib/agent/notes";
import { newTurn, TOOLS, type AgentHost } from "@/lib/agent/tools";
import "@/App.css";

const content = `
  <h1>Vectors</h1>
  <p>A vector has length and direction.</p>
  <p>Basis :: A spanning independent set</p>
  <img src="memnoter://asset/diagram.png">
  <p>Last line</p>
  <ul><li><p>Parent point</p><ul><li><p>Nested :: detail</p></li></ul></li><li><p>Sibling</p></li></ul>`;

function make(document_: Y.Doc) {
  const element = document.createElement("div");
  document.getElementById("editor")!.append(element);
  return new Editor({ element, extensions: noteExtensions({ document: document_ }) });
}

const openDoc = new Y.Doc();
const editor = make(openDoc);
let showing = true;
const host: NoteHost = { liveNote: () => showing ? { moduleId: "open", editor, isReady: true } : null };
let planned: Awaited<ReturnType<(typeof TOOLS)[number]["plan"]>>;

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
    newTurn,
    // What a tool would ask before running, without running it.
    plan: async (name: string, args: Record<string, unknown>) => {
      const agent = { ...host, context: () => ({ page: "/", moduleId: "open" }), open: async () => {} } as AgentHost;
      planned = await TOOLS.find(tool => tool.name === name)!.plan(args, agent);
      const { kind, removes, ask } = planned;
      return { kind, removes, ask };
    },
    run: () => planned.run().then(() => "", (error: Error) => error.message),
    show: (value: boolean) => { showing = value; },
    // The same note for both: the open editor and what is stored.
    reset: (markdown: string, numbered = false) => {
      showing = true;
      // New items, so an earlier case's edit cannot apply to this note.
      editor.commands.clearContent();
      editor.commands.setContent(parseMarkdown(markdown, editor.schema).map(node => node.toJSON()));
      // Numbering switched on for the second block, which Markdown cannot say.
      if (numbered) editor.commands.command(({ tr }) => !!tr.setNodeAttribute(tr.doc.child(0).nodeSize, "numberSection", true));
      const stored = window as unknown as { stored: { state: number[]; updates: unknown[] } };
      stored.stored = { state: Array.from(Y.encodeStateAsUpdate(openDoc)), updates: [] };
    },
  });
});
