/**
 * Citations from CSL-JSON, for every place that cites a reference.
 *
 *   const formatter = createCitationFormatter(library.map(r => r.csl), { style: "ieee", order });
 *   formatter.cite([{ id, locator: "12" }]);          // "[1, p. 12]"; APA: "(Smith, 2024, p. 12)"
 *   formatter.cite([{ id }], { narrative: true });    // "Smith [1]"; APA: "Smith (2024)"
 *   formatter.bibliography([id]);                     // [{ id, runs, text, html }]
 *
 * The style is APA 7 unless given. Pass every item that can appear in one
 * document: suffixes such as 2024a, author initials and numbers depend on the
 * whole set. The numbered styles (IEEE, Vancouver) number works in `order`, the
 * ids as they are first cited; items not in it follow as passed. Titles keep the
 * capitalisation they were stored with. Items are matched by their CSL `id`.
 */
import { cslYear, type CslItem } from "./csl.ts";
import { styles, type CitationStyle, type Cited } from "./styles.ts";
import { creators, familyName, initials, type Run } from "./text.ts";

export { CITATION_STYLES, isCitationStyle, type CitationStyle } from "./styles.ts";
export type { Run } from "./text.ts";
export type Cite = { id: string; locator?: string };
export type BibliographyEntry = { id: string; runs: Run[]; text: string; html: string };
export type CitationOptions = { style?: CitationStyle; order?: string[] };
export type CitationFormatter = {
  /** An in-text citation. Unknown ids are left out. */
  cite(cites: Cite[], options?: { narrative?: boolean }): string;
  /** "Smith, 2024": how a reference is named in a list, whatever the style. */
  label(id: string): string;
  /** Entries in reference-list order; all items when `ids` is omitted. */
  bibliography(ids?: string[]): BibliographyEntry[];
};

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const plain = (runs: Run[]) => runs.map(run => run.text).join("");
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]!);
export const runsToHtml = (runs: Run[]) => runs.map(run => run.italic ? `<i>${escapeHtml(run.text)}</i>` : escapeHtml(run.text)).join("");

export function createCitationFormatter(items: CslItem[], options: CitationStyle | CitationOptions = "apa"): CitationFormatter {
  const { style = "apa", order = [] } = typeof options === "string" ? { style: options } : options;
  const rules = styles[style];
  const sortKey = (item: CslItem) => creators(item).names.map(name => `${familyName(name)} ${name.given ?? ""}`).join("; ") || (item.title ?? "");
  const byYear = (a: CslItem, b: CslItem) => collator.compare(cslYear(a) ?? "", cslYear(b) ?? "");
  const byTitle = (a: CslItem, b: CslItem) => collator.compare(a.title ?? "", b.title ?? "");
  const alphabetical = [...items].sort((a, b) => collator.compare(sortKey(a), sortKey(b))
    || (rules.byTitle ? byTitle(a, b) || byYear(a, b) : byYear(a, b) || byTitle(a, b)));
  const given = new Map(items.map(item => [item.id ?? "", item]));
  const sorted = rules.numeric
    ? [...new Set([...order.flatMap(id => given.has(id) ? [given.get(id)!] : []), ...items])]
    : alphabetical;
  const byId = new Map(sorted.map(item => [item.id ?? "", item]));
  const numbers = new Map(sorted.map((item, index) => [item, index + 1]));

  const givenByFamily = new Map<string, Set<string>>();
  for (const item of sorted) {
    const first = creators(item).names[0];
    if (!first?.family || !first.given) continue;
    const known = givenByFamily.get(first.family) ?? new Set();
    givenByFamily.set(first.family, known.add(initials(first.given)));
  }
  const ambiguous = new Set([...givenByFamily].filter(([, given]) => given.size > 1).map(([family]) => family));

  const sameAuthors = new Map<string, CslItem[]>();
  const sameWork = new Map<string, CslItem[]>();
  const authorsOf = (item: CslItem) => JSON.stringify(creators(item).names.map(name => [familyName(name), name.given]));
  for (const item of alphabetical) {
    if (!creators(item).names.length) continue;
    const authors = authorsOf(item);
    sameAuthors.set(authors, [...sameAuthors.get(authors) ?? [], item]);
    const key = JSON.stringify([authors, cslYear(item) ?? ""]);
    sameWork.set(key, [...sameWork.get(key) ?? [], item]);
  }
  const suffixes = new Map<CslItem, string>();
  for (const group of sameWork.values()) {
    if (group.length > 1) group.forEach((item, index) => suffixes.set(item, String.fromCharCode(97 + index % 26)));
  }
  const cited = (item: CslItem, locator?: string): Cited => {
    const suffix = suffixes.get(item) ?? "";
    const first = creators(item).names[0];
    return {
      item, locator, number: numbers.get(item)!,
      ambiguous: !!first && ambiguous.has(familyName(first)),
      year: cslYear(item) ? `${cslYear(item)}${suffix}` : suffix ? `n.d.-${suffix}` : "n.d.",
      repeated: (sameAuthors.get(authorsOf(item))?.length ?? 0) > 1,
    };
  };

  return {
    cite(cites, { narrative = false } = {}) {
      const known = cites.flatMap(cite => {
        const item = byId.get(cite.id);
        return item ? [cited(item, cite.locator)] : [];
      }).sort((a, b) => a.number - b.number);
      return rules.cite(known, narrative);
    },
    label(id) {
      const item = byId.get(id);
      if (!item) return "";
      const work = cited(item);
      const { names } = creators(item);
      if (!names.length) return work.year;
      const short = work.ambiguous && names[0].given ? `${initials(names[0].given)} ${familyName(names[0])}` : familyName(names[0]);
      const authors = names.length > 2 ? `${short} et al.` : [short, ...names.slice(1).map(familyName)].join(" & ");
      return `${authors}, ${work.year}`;
    },
    bibliography(ids) {
      const wanted = ids && new Set(ids);
      return sorted.filter(item => !wanted || wanted.has(item.id ?? "")).map(item => {
        const runs = rules.entry(item, suffixes.get(item) ?? "", numbers.get(item)!);
        return { id: item.id ?? "", runs, text: plain(runs), html: runsToHtml(runs) };
      });
    },
  };
}
