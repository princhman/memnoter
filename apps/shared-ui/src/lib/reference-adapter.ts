import { useSyncExternalStore } from "react";
import { useSelector } from "@tanstack/react-store";
import type { DocumentStyle } from "./document-style";
import { call } from "@/lib/backend";
import { appStore } from "@/lib/store";
import type { CslItem } from "@/lib/references/index.ts";
import type { ReferenceLibrary } from "@/lib/references/library";
import type { CitationStyle } from "./reference-format";

// What the Word, slide and LaTeX editors need from the module's references.
export type { CslItem, CslName } from "@/lib/references/index.ts";
export type ModuleReference = { id: string; citationKey: string; csl: CslItem };

export function useReferencesEnabled() { return useSelector(appStore, state => state.references); }

// The style picked in Settings → References.
const styleOf = (state: { citationStyle: CitationStyle }) => state.citationStyle;
export const citationStyle = () => styleOf(appStore.state);
export function useCitationStyle() { return useSelector(appStore, styleOf); }

export async function listReferences(moduleId: string | null): Promise<ModuleReference[]> {
  if (!moduleId) return [];
  try {
    const library = await call<ReferenceLibrary>("references", { moduleId });
    return library.references.map(reference => ({ id: reference.id, citationKey: reference.citation_key, csl: { ...reference.csl, id: reference.id } }));
  } catch { return []; }
}

export { citationLabel, formatBibliography, formatCitation, isNumericStyle, issuedYear, type CitationStyle } from "./reference-format";

/** The style a document cites in: its own, else the one in Settings. */
export const documentCitationStyle = (own: DocumentStyle | null | undefined) => own?.get() ?? citationStyle();
export function useDocumentCitationStyle(own: DocumentStyle | null | undefined) {
  const global = useCitationStyle();
  const value = useSyncExternalStore(own?.subscribe ?? noSubscribe, () => own?.get() ?? null);
  return value ?? global;
}
const noSubscribe = () => () => {};
