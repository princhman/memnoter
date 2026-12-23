import type { CslItem, CslName } from "./csl.ts";

/** The DOI in a pasted DOI, `doi:` form or doi.org link. */
export function parseDoi(input: string): string | undefined {
  const value = input.trim().replace(/^doi:\s*/i, "").replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, "");
  const match = /^10\.\d{4,9}\/\S+$/.exec(value);
  if (!match) return;
  try { return decodeURIComponent(match[0]); } catch { return match[0]; }
}

const types: Record<string, string> = {
  "journal-article": "article-journal", "book-chapter": "chapter", "proceedings-article": "paper-conference",
  "posted-content": "article", monograph: "book", "edited-book": "book", "reference-book": "book",
  dissertation: "thesis", "reference-entry": "chapter",
};
const kept = ["volume", "issue", "page", "publisher", "publisher-place", "edition", "genre", "number", "DOI", "URL", "ISBN", "ISSN", "abstract"];
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
// Crossref titles can carry JATS or HTML markup.
const clean = (value: unknown) => String((Array.isArray(value) ? value[0] : value) ?? "")
  .replace(/<\/?[A-Za-z][^>]*>/g, "").replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => entities[name]).replace(/\s+/g, " ").trim();

/** Keeps the citation fields of a Crossref record and drops its bookkeeping. */
export function fromCrossref(record: Record<string, unknown>): CslItem {
  const type = String(record.type ?? "document");
  const csl: CslItem = { type: types[type] ?? type };
  for (const field of ["title", "container-title"]) {
    const value = clean(record[field]);
    if (value) csl[field] = value;
  }
  for (const role of ["author", "editor"] as const) {
    const names = record[role] as (CslName & { name?: string })[] | undefined;
    if (names?.length) csl[role] = names.map(({ family, given, suffix, literal, name }) =>
      family ? { family, ...(given ? { given } : {}), ...(suffix ? { suffix } : {}) } : { literal: literal ?? name ?? given ?? "" });
  }
  const issued = record.issued as CslItem["issued"];
  if (issued?.["date-parts"]?.[0]?.[0] != null) csl.issued = { "date-parts": issued["date-parts"] };
  for (const field of kept) {
    const value = record[field];
    if (value == null || value === "" || Array.isArray(value) && !value.length) continue;
    csl[field] = field === "abstract" ? clean(value) : Array.isArray(value) ? value[0] : value;
  }
  return csl;
}

export async function lookUpDoi(input: string): Promise<CslItem> {
  const doi = parseDoi(input);
  if (!doi) throw new Error("That isn’t a DOI. It looks like 10.1038/nature14539.");
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}/transform/application/vnd.citationstyles.csl+json`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => {
    throw new Error("Couldn’t reach Crossref. Check your connection and try again.");
  });
  if (response.status === 404) throw new Error("Crossref has no record of that DOI. Paste its BibTeX or enter it by hand.");
  if (!response.ok) throw new Error(`Crossref couldn’t answer (${response.status}). Try again in a moment.`);
  return fromCrossref(await response.json());
}
