/**
 * The "[@" picker's search. Everything a keystroke needs is prepared once per
 * library, in memory: labels, lower-cased text and each reference's quotes.
 */
import { createCitationFormatter } from "./format.ts";
import type { Quote, Reference, ReferenceLibrary } from "./library.ts";

/** More rows than anyone reads through; typing narrows them. */
export const SEARCH_LIMIT = 50;

export function indexLibrary(library: ReferenceLibrary) {
  const formatter = createCitationFormatter(library.references.map(reference => ({ ...reference.csl, id: reference.id })));
  const quotes = new Map<string, { quote: Quote; text: string }[]>();
  for (const quote of library.quotes) {
    let list = quotes.get(quote.reference_id);
    if (!list) quotes.set(quote.reference_id, list = []);
    list.push({ quote, text: quote.text.toLocaleLowerCase() });
  }
  const groups = [...library.groups, { id: null, name: library.groups.length ? "No group" : "References" }];
  const byGroup = new Map<string | null, Reference[]>();
  for (const reference of library.references) byGroup.set(reference.group_id, [...byGroup.get(reference.group_id) ?? [], reference]);
  return groups.flatMap(group => (byGroup.get(group.id) ?? []).map(reference => {
    const title = reference.csl.title || "Untitled";
    const label = formatter.label(reference.id);
    const authors = reference.csl.author?.map(name => name.family ?? name.literal).join(" ") ?? "";
    return {
      reference, title, label, group: group.name,
      text: `${title} ${label} ${reference.citation_key} ${authors}`.toLocaleLowerCase(),
      quotes: quotes.get(reference.id) ?? [],
    };
  }));
}

export type SearchHit = { reference: Reference; quote?: Quote; title: string; group: string; label: string };

/**
 * References in Files order, each followed by its quotes. Every word of the
 * query must be in the reference, or in it and the quote together.
 */
export function searchLibrary(index: ReturnType<typeof indexLibrary>, query: string, limit = SEARCH_LIMIT): SearchHit[] {
  const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const hits: SearchHit[] = [];
  for (const entry of index) {
    const { reference, title, group, label } = entry;
    const missing = terms.filter(term => !entry.text.includes(term));
    if (!missing.length) hits.push({ reference, title, group, label });
    for (const { quote, text } of entry.quotes) {
      if (hits.length >= limit) return hits;
      if (missing.every(term => text.includes(term))) hits.push({ reference, quote, title, group, label });
    }
    if (hits.length >= limit) return hits;
  }
  return hits;
}
