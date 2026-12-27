import * as Y from "yjs";
import Collaboration from "@tiptap/extension-collaboration";
import { ImageMoveHistory } from "@/lib/image-move-history";
import { Flashcards } from "@/lib/flashcards";
import { ItalicCaret } from "@/lib/italic-caret";
import { createRoot } from "react-dom/client";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { FilesContext, SavedImage, InlineImage } from "@/components/saved-image";
import { TooltipProvider } from "@/components/ui/tooltip";
import "@/App.css";

function ImageEditor() {
  const editor = useEditor({
    extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: new Y.Doc() }), Flashcards, ItalicCaret, ImageMoveHistory, SavedImage, InlineImage],
    content: "<p>Image preview test</p>",
    onCreate: ({ editor }) => Object.assign(window, { editor, Y }),
  });
  const files = (window as Window & { imageTestFiles?: React.ContextType<typeof FilesContext> }).imageTestFiles;
  const content = <EditorContent editor={editor} />;
  return <TooltipProvider>{files ? <FilesContext.Provider value={files}>{content}</FilesContext.Provider> : content}</TooltipProvider>;
}

createRoot(document.getElementById("root")!).render(<ImageEditor />);
