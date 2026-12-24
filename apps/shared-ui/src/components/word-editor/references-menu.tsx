import { createContext, useContext, useRef, useState, type RefObject } from "react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { DocxEditorRef } from "@stll/folio-react";
import { BookMarked, Quote } from "lucide-react";
import { toast } from "sonner";
import { ReferencePicker } from "@/components/reference-picker";
import { citationStyle, listReferences, useReferencesEnabled } from "@/lib/reference-adapter";
import { readWordSources } from "@/lib/word-bibliography";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { citedWorks, hasWordBibliography, insertWordBibliography, insertWordCitation, type CitedWorks } from "./citations";
import { MenuItem } from "./toolbar/shared";

/** What the citation tools need from the open document. */
export type WordReferences = { moduleId: string | null; sourceBytes: () => Uint8Array | null; onCited: () => void };
export const WordReferencesContext = createContext<WordReferences | null>(null);

export function useWordReferenceActions(editor: RefObject<DocxEditorRef | null>) {
  const context = useContext(WordReferencesContext);
  const enabled = useReferencesEnabled();
  const [picking, setPicking] = useState(false);
  // The picker takes focus; the citation goes where the caret was when it opened.
  const caret = useRef<{ view: EditorView; from: number; to: number } | null>(null);
  const restoreCaret = () => {
    const target = caret.current;
    caret.current = null;
    if (!target || target.view.isDestroyed) return;
    const size = target.view.state.doc.content.size;
    target.view.focus();
    target.view.dispatch(target.view.state.tr.setSelection(TextSelection.create(target.view.state.doc, Math.min(target.from, size), Math.min(target.to, size))));
  };
  if (!context?.moduleId || !enabled) return null;
  const moduleId = context.moduleId;
  const works = async (): Promise<CitedWorks> => {
    const bytes = context.sourceBytes();
    const [references, sources] = await Promise.all([listReferences(context.moduleId), bytes ? readWordSources(bytes).catch(() => new Map()) : new Map()]);
    return { style: citationStyle(), references, sources, cited: citedWorks(editor.current, references, sources) };
  };
  const bibliography = async () => {
    if (!insertWordBibliography(editor.current, await works())) toast.error("Could not insert the bibliography");
    else context.onCited();
  };
  return {
    items: (disabled: boolean) => <>
      <DropdownMenuSeparator />
      <MenuItem label="Citation…" icon={Quote} action={() => {
        const view = editor.current?.getEditorRef()?.getActiveView();
        caret.current = view ? { view, from: view.state.selection.from, to: view.state.selection.to } : null;
        setPicking(true);
      }} disabled={disabled} />
      <MenuItem label={hasWordBibliography(editor.current) ? "Update citations and bibliography" : "Bibliography"} icon={BookMarked} action={() => { void bibliography(); }} disabled={disabled} />
    </>,
    dialog: picking && <ReferencePicker moduleId={moduleId} onClose={() => { setPicking(false); restoreCaret(); }}
      onInsert={async picked => {
        setPicking(false);
        const cited = await works();
        restoreCaret();
        if (insertWordCitation(editor.current, picked, cited)) context.onCited();
        else toast.error("Could not insert the citation");
      }} />,
  };
}
