import { useSelector } from "@tanstack/react-store";
import { call } from "@/lib/backend";
import { appStore } from "@/lib/store";
import type { CslItem } from "@/lib/references/index.ts";
import type { ReferenceLibrary } from "@/lib/references/library";

// What the Word, slide and LaTeX editors need from the module's references.
export type { CslItem, CslName } from "@/lib/references/index.ts";
export type ModuleReference = { id: string; citationKey: string; csl: CslItem };

export function useReferencesEnabled() { return useSelector(appStore, state => state.references); }

export async function listReferences(moduleId: string | null): Promise<ModuleReference[]> {
  if (!moduleId) return [];
  try {
    const library = await call<ReferenceLibrary>("references", { moduleId });
    return library.references.map(reference => ({ id: reference.id, citationKey: reference.citation_key, csl: { ...reference.csl, id: reference.id } }));
  } catch { return []; }
}

export { citationLabel, formatBibliography, formatCitation, issuedYear } from "./reference-format";
