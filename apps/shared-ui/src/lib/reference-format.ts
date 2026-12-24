import { createCitationFormatter, cslYear, type CitationFormatter, type CslItem } from "@/lib/references/index.ts";

/** The styles Settings → References offers; APA 7 is the default. */
export type CitationStyle = "apa" | "mla" | "chicago" | "harvard" | "ieee" | "vancouver";
export const isNumericStyle = (style: CitationStyle) => style === "ieee" || style === "vancouver";
// Typed for every style; the core formatter falls back to APA for one it lacks.
const formatter = createCitationFormatter as unknown as (items: CslItem[], style?: CitationStyle) => CitationFormatter;

export const issuedYear = (item: CslItem) => cslYear(item) ?? "n.d.";
// The formatter names works by id; Word's own sources have only their tag.
const withIds = (items: CslItem[]) => items.map((item, index) => ({ ...item, id: item.id ?? `item-${index}` }));
const sameWork = (a: CslItem, b: CslItem) => a === b || (!!a.id && a.id === b.id);

/**
 * In-text citation for one or more works: "(Smith, 2020; Lee & Park, 2019)" in
 * APA, "[2], [3]" in IEEE. `cited` lists every work the document cites, in order
 * of first appearance: numeric styles number by it, and author-date styles use
 * it to tell same-name authors apart.
 */
export function formatCitation(items: CslItem[], style: CitationStyle = "apa", cited: CslItem[] = []) {
  const works = [...cited, ...items.filter(item => !cited.some(other => sameWork(item, other)))];
  const identified = withIds(works);
  const ids = items.map(item => identified[works.findIndex(work => sameWork(work, item))].id);
  return formatter(identified, style).cite(ids.map(id => ({ id })));
}
/** "Lee & Park, 2019": how one work is named in the picker. */
export function citationLabel(item: CslItem, style: CitationStyle = "apa") {
  const [identified] = withIds([item]);
  return formatter([identified], style).label(identified.id);
}
/** Reference-list entries as plain text; numeric styles keep the given (first-appearance) order. */
export function formatBibliography(items: CslItem[], style: CitationStyle = "apa") {
  return formatter(withIds(items), style).bibliography().map(entry => entry.text);
}
