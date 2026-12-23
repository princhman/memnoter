import { createContext, useContext, useState, type RefObject } from "react";
import type { DocxEditorRef } from "@stll/folio-react";
import { BookMarked, Quote } from "lucide-react";
import { toast } from "sonner";
import { ReferencePicker } from "@/components/reference-picker";
import { listReferences, useReferencesEnabled } from "@/lib/reference-adapter";
import { readWordSources } from "@/lib/word-bibliography";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { citedWorks, hasWordBibliography, insertWordBibliography, insertWordCitation } from "./citations";
import { MenuItem } from "./toolbar/shared";

/** What the citation tools need from the open document. */
export type WordReferences = { moduleId: string | null; sourceBytes: () => Uint8Array | null; onCited: () => void };
export const WordReferencesContext = createContext<WordReferences | null>(null);

export function useWordReferenceActions(editor: RefObject<DocxEditorRef | null>) {
  const context = useContext(WordReferencesContext);
  const enabled = useReferencesEnabled();
  const [picking, setPicking] = useState(false);
  if (!context?.moduleId || !enabled) return null;
  const moduleId = context.moduleId;
  const bibliography = async () => {
    const bytes = context.sourceBytes();
    const [references, sources] = await Promise.all([listReferences(context.moduleId), bytes ? readWordSources(bytes).catch(() => new Map()) : new Map()]);
    if (!insertWordBibliography(editor.current, citedWorks(editor.current, references, sources))) toast.error("Could not insert the bibliography");
  };
  return {
    items: (disabled: boolean) => <>
      <DropdownMenuSeparator />
      <MenuItem label="Citation…" icon={Quote} action={() => setPicking(true)} disabled={disabled} />
      <MenuItem label={hasWordBibliography(editor.current) ? "Update bibliography" : "Bibliography"} icon={BookMarked} action={() => { void bibliography(); }} disabled={disabled} />
    </>,
    dialog: picking && <ReferencePicker moduleId={moduleId} onClose={() => { setPicking(false); editor.current?.focus(); }}
      onInsert={picked => {
        setPicking(false);
        if (insertWordCitation(editor.current, picked)) context.onCited();
        else toast.error("Could not insert the citation");
      }} />,
  };
}
