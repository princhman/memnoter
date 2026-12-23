import { toBibtex } from "@/lib/references/index.ts";
import type { ModuleReference } from "@/lib/reference-adapter";
import type { LatexProject } from "./project";

// The open module's references, for \cite completion. The editor sets them
// when the References toggle is on; completion reads them with the project's
// own .bib keys.
const loaded = new WeakMap<LatexProject, readonly ModuleReference[]>();
export function setProjectReferences(project: LatexProject, references: readonly ModuleReference[]) { loaded.set(project, references); }
export function projectReferences(project: LatexProject) { return loaded.get(project) ?? []; }

export const BIB_FILE = "references.bib";
/** The module's references as one .bib file, sorted by key. */
export function referencesBib(references: readonly ModuleReference[]) {
  const entries = [...references].sort((a, b) => a.citationKey.localeCompare(b.citationKey))
    .map(({ citationKey, csl }) => ({ citationKey, csl: { ...csl, id: undefined } }));
  return `% Written by Memnoter from this module's references. Edits here are replaced when it is updated.\n\n${toBibtex(entries)}\n`;
}
