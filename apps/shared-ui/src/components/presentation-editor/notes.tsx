import { useLayoutEffect, useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Button } from "../ui/button";
import { usePresentationValue } from "./state";
const notesValue = (s: EditorSnapshot) => ({ index: s.currentSlide, mode: s.mode, hasNotes: s.notes.length > 0 });
export function SpeakerNotes({ editor, documentId }: { editor: PptxEditorInstance; documentId: string }) {
  const state = usePresentationValue(editor, notesValue);
  const [open, setOpen] = useState(localStorage.getItem(`presentation-notes-open-${documentId}`) === "true");
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { const sync = () => { if (field.current && field.current.value !== editor.snapshot().notes) field.current.value = editor.snapshot().notes; }; sync(); return editor.subscribe(sync); }, [editor, state.index, open]);
  return <div className="presentation-notes"><Button variant="ghost" size="sm" className="h-8 w-full justify-start gap-2 px-4 text-xs text-muted-foreground" aria-expanded={open} onClick={() => { setOpen(!open); localStorage.setItem(`presentation-notes-open-${documentId}`, String(!open)); }}>{open ? <ChevronDown /> : <ChevronUp />}{state.hasNotes ? "Speaker notes" : "Add speaker notes"}</Button>{open && <textarea ref={field} aria-label="Speaker notes" placeholder="Add speaker notes" disabled={state.mode === "view"} style={{ height: localStorage.getItem("presentation-notes-height") ?? "96px" }} onInput={e => { editor.exec({ type: "setNotes", index: state.index, text: e.currentTarget.value }); }} onPointerUp={e => localStorage.setItem("presentation-notes-height", `${e.currentTarget.offsetHeight}px`)} />}</div>;
}
