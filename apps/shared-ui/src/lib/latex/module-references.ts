import type { CslItem, CslName, ModuleReference } from "@/lib/reference-adapter";
import type { LatexProject } from "./project";

// The open module's references, for \cite completion. The editor sets them
// when the References toggle is on; completion reads them with the project's
// own .bib keys.
const loaded = new WeakMap<LatexProject, readonly ModuleReference[]>();
export function setProjectReferences(project: LatexProject, references: readonly ModuleReference[]) { loaded.set(project, references); }
export function projectReferences(project: LatexProject) { return loaded.get(project) ?? []; }

export const BIB_FILE = "references.bib";
const ENTRY_TYPES: Record<string, string> = {
  book: "book", chapter: "incollection", "article-journal": "article", "article-magazine": "article", "article-newspaper": "article",
  "paper-conference": "inproceedings", report: "techreport", thesis: "phdthesis", webpage: "online", "post-weblog": "online", dataset: "misc",
};
/** A BibTeX key: what \cite accepts without escaping. */
export function bibKey(citationKey: string) { return citationKey.replace(/[^A-Za-z0-9_:.-]/g, "_") || "ref"; }
const brace = (value: string) => value.replace(/\\/g, "\\textbackslash{}").replace(/([{}%&$#_])/g, "\\$1").replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}");
const people = (names: CslName[]) => names.map(name => name.literal ? `{${brace(name.literal)}}` : [name.family, name.given].filter(Boolean).map(part => brace(part!)).join(", ")).join(" and ");

export function bibEntry(key: string, item: CslItem) {
  const date = item.issued?.["date-parts"]?.[0] ?? [];
  const container = item.type === "chapter" ? "booktitle" : item.type === "paper-conference" ? "booktitle" : item.type?.startsWith("article") ? "journal" : "howpublished";
  const fields: [string, unknown][] = [
    ["author", item.author?.length ? people(item.author) : undefined], ["editor", item.editor?.length ? people(item.editor) : undefined],
    ["title", item.title && `{${brace(item.title)}}`], [container, item["container-title"] && brace(item["container-title"])],
    ["year", date[0] ?? item.issued?.literal], ["month", date[1]], ["publisher", item.publisher && brace(item.publisher)],
    ["address", item["publisher-place"] && brace(item["publisher-place"])], ["volume", item.volume], ["number", item.issue],
    ["pages", item.page?.replace(/(\d)\s*[-–]\s*(\d)/, "$1--$2")], ["edition", item.edition], ["doi", item.DOI], ["url", item.URL],
  ];
  const body = fields.filter(([, value]) => value !== undefined && value !== null && value !== "").map(([name, value]) => `  ${name} = {${value}}`).join(",\n");
  return `@${ENTRY_TYPES[item.type ?? ""] ?? "misc"}{${key},\n${body}\n}`;
}

/** The module's references as one .bib file, sorted by key. */
export function referencesBib(references: readonly ModuleReference[]) {
  const seen = new Set<string>();
  const entries = references.map(reference => ({ key: bibKey(reference.citationKey), csl: reference.csl }))
    .filter(({ key }) => !seen.has(key) && seen.add(key)).sort((a, b) => a.key.localeCompare(b.key));
  return `% Written by Memnoter from this module's references. Edits here are replaced when it is updated.\n\n${entries.map(({ key, csl }) => bibEntry(key, csl)).join("\n\n")}\n`;
}
