// The Contents list on its own: nothing around it redraws it after an edit.
import * as Y from "yjs";
import { createRoot } from "react-dom/client";
import { useEditor } from "@tiptap/react";
import { noteExtensions } from "@/lib/editor-schema";
import { NoteContentsPage } from "@/components/note-contents-page";
import "@/App.css";

function Contents() {
  const editor = useEditor({
    extensions: noteExtensions({ document: new Y.Doc() }),
    onCreate: ({ editor }) => {
      editor.commands.setContent('<h1 data-toc-id="a">Empty</h1><h1 data-toc-id="b">Next</h1>');
    },
  });
  return editor && <NoteContentsPage editor={editor} moduleId="m1" />;
}
createRoot(document.getElementById("root")!).render(<Contents />);
