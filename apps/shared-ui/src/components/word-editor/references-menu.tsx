import { createContext, useContext, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { DocxEditorRef } from "@stll/folio-react";
import { BookMarked, BookType, Quote } from "lucide-react";
import { toast } from "sonner";
import { ReferencePicker } from "@/components/reference-picker";
import { documentCitationStyle, listReferences, useCitationStyle, useReferencesEnabled } from "@/lib/reference-adapter";
import { CITATION_STYLES, type CitationStyle } from "@/lib/references/index.ts";
import type { DocumentStyle } from "@/lib/document-style";
import { readWordSources } from "@/lib/word-bibliography";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { citedWorks, hasWordBibliography, insertWordBibliography, insertWordCitation, refreshWordCitations, type CitedWorks } from "./citations";
import { MenuItem, SubMenu } from "./toolbar/shared";

/** What the citation tools need from the open document. */
export type WordReferences = { moduleId: string | null; sourceBytes: () => Uint8Array | null; onCited: () => void; style: DocumentStyle; onStyleChanged: () => void };
export const WordReferencesContext = createContext<WordReferences | null>(null);

const noSubscribe = () => () => {};

export function useWordReferenceActions(editor: RefObject<DocxEditorRef | null>) {
  const context = useContext(WordReferencesContext);
  const enabled = useReferencesEnabled();
  const [picking, setPicking] = useState(false);
  const own = useSyncExternalStore(context?.style.subscribe ?? noSubscribe, () => context?.style.get() ?? null);
  const fallback = useCitationStyle();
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
    return { style: documentCitationStyle(context.style), references, sources, cited: citedWorks(editor.current, references, sources) };
  };
  const bibliography = async () => {
    if (!insertWordBibliography(editor.current, await works())) toast.error("Could not insert the bibliography");
    else context.onCited();
  };
  // The document's own style overrides Settings; changing it rewrites what it cites.
  const chooseStyle = async (style: CitationStyle | null) => {
    context.style.set(style);
    context.onStyleChanged();
    const cited = await works();
    if (hasWordBibliography(editor.current)) insertWordBibliography(editor.current, cited);
    else refreshWordCitations(editor.current, cited);
  };
  const label = (style: CitationStyle) => CITATION_STYLES.find(entry => entry.id === style)?.label ?? style;
  return {
    items: (disabled: boolean) => <>
      <DropdownMenuSeparator />
      <MenuItem label="Citation…" icon={Quote} action={() => {
        const view = editor.current?.getEditorRef()?.getActiveView();
        caret.current = view ? { view, from: view.state.selection.from, to: view.state.selection.to } : null;
        setPicking(true);
      }} disabled={disabled} />
      <MenuItem label={hasWordBibliography(editor.current) ? "Update citations and bibliography" : "Bibliography"} icon={BookMarked} action={() => { void bibliography(); }} disabled={disabled} />
      <SubMenu label="Citation style" icon={BookType} value={label(own ?? fallback)}>
        <MenuItem label={`Settings default (${label(fallback)})`} icon={BookType} checked={own === null} action={() => { void chooseStyle(null); }} disabled={disabled} />
        <DropdownMenuSeparator />
        {CITATION_STYLES.map(style => <MenuItem key={style.id} label={style.label} icon={BookType} checked={own === style.id} action={() => { void chooseStyle(style.id); }} disabled={disabled} />)}
      </SubMenu>
    </>,
    dialog: picking && <ReferencePicker moduleId={moduleId} style={own ?? fallback} onClose={() => { setPicking(false); restoreCaret(); }}
      onInsert={async picked => {
        setPicking(false);
        const cited = await works();
        restoreCaret();
        if (insertWordCitation(editor.current, picked, cited)) context.onCited();
        else toast.error("Could not insert the citation");
      }} />,
  };
}
