import type { Editor } from "@tiptap/core";
import {
  createContext,
  type ReactNode,
  useState,
  type Dispatch,
  type SetStateAction,
  useContext,
} from "react";

// isReady: the content has loaded and the saved view has been restored.
type ActiveEditor = { moduleId: string; editor: Editor; isReady: boolean; loadError: Error | null; insertQuote: ReturnType<typeof import("./note-document").useNoteDocument>["insertQuote"]; insertTextQuote: ReturnType<typeof import("./note-document").useNoteDocument>["insertTextQuote"];
  /** Saves audio files and inserts them. Resolves to whether the note has them all. */
  insertAudio: (editor: Editor, files: File[], position: number) => Promise<boolean>; };

const Context = createContext<{
  activeEditor: ActiveEditor | null;
  setActiveEditor: Dispatch<SetStateAction<ActiveEditor | null>>;
} | null>(null);

export function ActiveEditorProvider({ children }: { children: ReactNode }) {
  const [activeEditor, setActiveEditor] = useState<ActiveEditor | null>(null);

  return (
    <Context.Provider value={{ activeEditor, setActiveEditor }}>
      {children}
    </Context.Provider>
  );
}

export function useActiveEditor() {
  const context = useContext(Context);
  if (!context) throw new Error("ActiveEditorProvider is missing");
  return context;
}
