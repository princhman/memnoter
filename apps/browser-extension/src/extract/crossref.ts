import type { CslItem, CslName } from "../types.ts";
import type { Extraction } from "./index.ts";
import { clean } from "./values.ts";

const TYPES: Record<string, string> = {
  "journal-article": "article-journal",
  "proceedings-article": "paper-conference",
  "book-chapter": "chapter",
  book: "book",
  monograph: "book",
  "edited-book": "book",
  report: "report",
  dissertation: "thesis",
  "posted-content": "article",
};

const comparable = (value?: string) => (value ?? "").toLowerCase().replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}]+/gu, "");

function isThin({ csl }: Extraction) {
  if (!csl.title || !csl.author?.length || !csl.issued) return true;
  return csl.type === "webpage" || (csl.type === "article-journal" && !csl["container-title"]);
}

/**
 * Fill a thin citation from Crossref. Only the DOI is sent. Fields the page
 * stated are kept; a DOI merely seen in the text must also match the title.
 */
export async function enrich(extraction: Extraction, fetcher: typeof fetch = fetch): Promise<CslItem> {
  const { csl, doiSource } = extraction;
  const unverified = doiSource === "body";
  const drop = () => {
    if (!unverified) return csl;
    const { DOI: _, ...rest } = csl;
    return { ...rest, id: csl.URL };
  };
  // arXiv DOIs are registered with DataCite, not Crossref.
  if (!csl.DOI || /^10\.48550\//i.test(csl.DOI) || (!unverified && !isThin(extraction))) return drop();
  let work: Record<string, any>;
  try {
    const response = await fetcher(`https://api.crossref.org/works/${encodeURIComponent(csl.DOI)}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!response.ok) return drop();
    work = (await response.json()).message;
  } catch {
    return drop();
  }
  const title = clean(work.title?.[0])?.replace(/<[^>]+>/g, "");
  if (unverified) {
    const theirs = comparable(title);
    const ours = comparable(csl.title);
    if (theirs.length < 12 || !(ours.includes(theirs) || (ours.length >= 12 && theirs.includes(ours)))) return drop();
  }
  const author: CslName[] = (work.author ?? []).map((person: Record<string, string>) =>
    person.family ? { family: person.family, given: person.given } : { literal: person.name },
  );
  const found: Partial<CslItem> = {
    title,
    author: author.length ? author : undefined,
    issued: work.issued?.["date-parts"]?.[0]?.[0] ? { "date-parts": work.issued["date-parts"] } : undefined,
    "container-title": clean(work["container-title"]?.[0]),
    publisher: clean(work.publisher),
    volume: clean(work.volume),
    issue: clean(work.issue),
    page: clean(work.page),
    ISSN: clean(work.ISSN?.[0]),
    ISBN: clean(work.ISBN?.[0]),
  };
  const result = { ...csl } as Record<string, unknown>;
  // A plain web page's guessed title and site name give way to the record.
  const generic = csl.type === "webpage";
  if (generic) delete result["container-title"];
  for (const [key, value] of Object.entries(found)) {
    if (value !== undefined && (result[key] === undefined || (generic && key === "title") || (key === "author" && !csl.author?.length))) {
      result[key] = value;
    }
  }
  if (generic && TYPES[work.type]) result.type = TYPES[work.type];
  return result as unknown as CslItem;
}
