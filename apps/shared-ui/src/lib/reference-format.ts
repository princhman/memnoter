import { createCitationFormatter, cslYear, type CslItem } from "@/lib/references/index.ts";

export const issuedYear = (item: CslItem) => cslYear(item) ?? "n.d.";
// The formatter names works by id; Word's own sources have only their tag.
const withIds = (items: CslItem[]) => items.map((item, index) => ({ ...item, id: item.id ?? `item-${index}` }));

/** APA 7 parenthetical citation for one or more works: "(Smith, 2020; Lee & Park, 2019)". */
export function formatCitation(items: CslItem[]) {
  const identified = withIds(items);
  return createCitationFormatter(identified).cite(identified.map(item => ({ id: item.id })));
}
/** "Lee & Park, 2019": how one work is named in the picker. */
export function citationLabel(item: CslItem) {
  const [identified] = withIds([item]);
  return createCitationFormatter([identified]).label(identified.id);
}
/** APA 7 reference-list entries in list order, as plain text. */
export function formatBibliography(items: CslItem[]) {
  return createCitationFormatter(withIds(items)).bibliography().map(entry => entry.text);
}
