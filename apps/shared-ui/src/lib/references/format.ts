/**
 * APA 7 citations from CSL-JSON, for every place that cites a reference.
 *
 *   const formatter = createCitationFormatter(library.map(r => r.csl));
 *   formatter.cite([{ id, locator: "12" }]);          // "(Smith, 2024, p. 12)"
 *   formatter.cite([{ id }], { narrative: true });    // "Smith (2024)"
 *   formatter.bibliography([id]);                     // [{ id, runs, text, html }]
 *
 * Pass every item that can appear in one document: the 2024a/2024b suffixes and
 * author initials that tell works apart depend on the whole set. Titles keep the
 * capitalisation they were stored with. Items are matched by their CSL `id`.
 */
import { cslYear, type CslItem, type CslName } from "./csl.ts";

export type CitationStyle = "apa";
export type Run = { text: string; italic?: boolean };
export type Cite = { id: string; locator?: string };
export type BibliographyEntry = { id: string; runs: Run[]; text: string; html: string };
export type CitationFormatter = {
  /** An in-text citation. Unknown ids are left out. */
  cite(cites: Cite[], options?: { narrative?: boolean }): string;
  /** "Smith, 2024": how a reference is named in a list. */
  label(id: string): string;
  /** Entries in reference-list order; all items when `ids` is omitted. */
  bibliography(ids?: string[]): BibliographyEntry[];
};

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const standalone = new Set(["book", "webpage", "post-weblog", "report", "thesis", "manuscript", "document"]);
const dated = new Set(["webpage", "post-weblog", "article-magazine", "article-newspaper"]);
const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });

const familyName = (name: CslName) => name.family ?? name.literal ?? name.given ?? "";
const initials = (given: string) => given.trim().split(/\s+/).filter(Boolean)
  .map(part => part.split("-").filter(Boolean).map(piece => `${[...piece][0].toUpperCase()}.`).join("-"))
  .join(" ");
const inverted = (name: CslName) => {
  if (!name.family || !name.given) return familyName(name);
  return `${name.family}, ${initials(name.given)}${name.suffix ? `, ${name.suffix}` : ""}`;
};
const direct = (name: CslName) => name.family && name.given ? `${initials(name.given)} ${name.family}` : familyName(name);

function joinNames(names: string[], serialComma = true) {
  if (names.length < 2) return names[0] ?? "";
  if (names.length === 2 && !serialComma) return names.join(" & ");
  return `${names.slice(0, -1).join(", ")}, & ${names[names.length - 1]}`;
}

/** The people an entry is filed under: authors, else the editors of the work. */
function creators(item: CslItem) {
  if (item.author?.length) return { names: item.author, editors: false };
  return { names: item.editor ?? [], editors: !!item.editor?.length };
}

const sentence = (text: string) => /[.?!]["”]?$/.test(text) ? text : `${text}.`;
const pageRange = (pages: string) => pages.replace(/\s*-+\s*/g, "–");
const isRange = (pages: string) => /[-–,]/.test(pages);

function dateText(item: CslItem, suffix: string) {
  const year = cslYear(item);
  if (!year) return suffix ? `n.d.-${suffix}` : "n.d.";
  const [, month, day] = item.issued?.["date-parts"]?.[0] ?? [];
  const name = dated.has(item.type ?? "") ? months[Number(month) - 1] : undefined;
  return `${year}${suffix}${name ? `, ${name}${day ? ` ${Number(day)}` : ""}` : ""}`;
}

function titleRuns(item: CslItem, italic: boolean): Run[] {
  const title = item.title?.trim() || "Untitled";
  const runs: Run[] = [{ text: title, italic }];
  const notes: string[] = [];
  if (item.type === "book" || item.type === "chapter") {
    if (item.type === "book" && item.edition) notes.push(`${ordinal(item.edition)} ed.`);
  } else if (item.type === "report" && item.number) {
    notes.push(`${item.genre ?? "Report"} No. ${item.number}`);
  } else if (item.type === "thesis") {
    notes.push(item.genre ?? "Thesis");
  }
  if (item.type === "thesis" && item.publisher) notes[0] += `, ${item.publisher}`;
  if (notes.length) runs.push({ text: item.type === "thesis" ? ` [${notes[0]}]` : ` (${notes[0]})` });
  return runs;
}

function ordinal(edition: string | number) {
  const number = Number(edition);
  if (!Number.isInteger(number)) return String(edition);
  const suffix = number % 100 >= 11 && number % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][number % 10] ?? "th";
  return `${number}${suffix}`;
}

/** Ends the last run with a period, without doubling one. */
function close(runs: Run[]) {
  const last = runs[runs.length - 1];
  if (!/[.?!]["”]?$/.test(last.text)) runs.push({ text: "." });
  return runs;
}

/** Everything after the authors, date and title. */
function sourceRuns(item: CslItem): Run[] {
  const container = item["container-title"]?.trim();
  const pages = item.page ? pageRange(String(item.page)) : "";
  const runs: Run[] = [];
  if (item.type === "chapter" || item.type === "paper-conference" && container && (item.editor?.length || item.publisher)) {
    const editors = item.author?.length && item.editor?.length
      ? `${joinNames(item.editor.map(direct), false)} (${item.editor.length > 1 ? "Eds." : "Ed."}), ` : "";
    const details = [item.edition ? `${ordinal(item.edition)} ed.` : "", pages ? `${isRange(pages) ? "pp." : "p."} ${pages}` : ""].filter(Boolean).join(", ");
    if (container) runs.push({ text: `In ${editors}` }, { text: container, italic: true }, { text: `${details ? ` (${details})` : ""}.` });
    if (item.publisher) runs.push({ text: ` ${sentence(item.publisher)}` });
  } else if (!standalone.has(item.type ?? "")) {
    if (container) {
      runs.push({ text: container, italic: true });
      if (item.volume) runs.push({ text: ", " }, { text: String(item.volume), italic: true });
      if (item.issue) runs.push({ text: item.volume ? `(${item.issue})` : `, (${item.issue})` });
      if (pages) runs.push({ text: `, ${pages}` });
      close(runs);
    } else if (item.publisher) runs.push({ text: sentence(item.publisher) });
  } else {
    // APA omits a publisher or site that is also the author.
    const source = item.type === "webpage" || item.type === "post-weblog" ? container : item.type === "thesis" ? "" : item.publisher ?? container;
    const author = item.author?.length === 1 ? familyName(item.author[0]) : "";
    if (source && source !== author) runs.push({ text: sentence(source) });
  }
  const link = item.DOI ? `https://doi.org/${item.DOI.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")}` : item.URL;
  if (link) runs.push({ text: runs.length ? ` ${link}` : link });
  return runs;
}

function entryRuns(item: CslItem, suffix: string): Run[] {
  const { names, editors } = creators(item);
  const italic = standalone.has(item.type ?? "");
  const date: Run = { text: `(${dateText(item, suffix)}).` };
  let head: Run[];
  if (names.length) {
    const listed = names.length > 20
      ? `${names.slice(0, 19).map(inverted).join(", ")}, . . . ${inverted(names[names.length - 1])}`
      : joinNames(names.map(inverted));
    const role = editors ? ` (${names.length > 1 ? "Eds." : "Ed."}).` : "";
    head = [{ text: `${role ? listed + role : sentence(listed)} ` }, date, { text: " " }, ...close(titleRuns(item, italic))];
  } else {
    head = [...close(titleRuns(item, italic)), { text: " " }, date];
  }
  const source = sourceRuns(item);
  return source.length ? [...head, { text: " " }, ...source] : head;
}

function citedAuthors(item: CslItem, ambiguous: Set<string>, narrative: boolean) {
  const { names } = creators(item);
  if (!names.length) {
    const title = item.title?.trim() || "Untitled";
    return standalone.has(item.type ?? "") ? title : `“${title}”`;
  }
  const short = (name: CslName) => ambiguous.has(familyName(name)) && name === names[0] && name.given
    ? `${initials(name.given)} ${familyName(name)}` : familyName(name);
  if (names.length > 2) return `${short(names[0])} et al.`;
  return names.map(short).join(narrative ? " and " : " & ");
}

const plain = (runs: Run[]) => runs.map(run => run.text).join("");
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]!);
export const runsToHtml = (runs: Run[]) => runs.map(run => run.italic ? `<i>${escapeHtml(run.text)}</i>` : escapeHtml(run.text)).join("");

export function createCitationFormatter(items: CslItem[], _style: CitationStyle = "apa"): CitationFormatter {
  const sortKey = (item: CslItem) => creators(item).names.map(name => `${familyName(name)} ${name.given ?? ""}`).join("; ") || (item.title ?? "");
  const sorted = [...items].sort((a, b) => collator.compare(sortKey(a), sortKey(b))
    || collator.compare(cslYear(a) ?? "", cslYear(b) ?? "") || collator.compare(a.title ?? "", b.title ?? ""));
  const byId = new Map(sorted.map(item => [item.id ?? "", item]));

  const givenByFamily = new Map<string, Set<string>>();
  for (const item of sorted) {
    const first = creators(item).names[0];
    if (!first?.family || !first.given) continue;
    const known = givenByFamily.get(first.family) ?? new Set();
    givenByFamily.set(first.family, known.add(initials(first.given)));
  }
  const ambiguous = new Set([...givenByFamily].filter(([, given]) => given.size > 1).map(([family]) => family));

  const sameWork = new Map<string, CslItem[]>();
  for (const item of sorted) {
    const { names } = creators(item);
    if (!names.length) continue;
    const key = JSON.stringify([names.map(name => [familyName(name), name.given]), cslYear(item) ?? ""]);
    sameWork.set(key, [...sameWork.get(key) ?? [], item]);
  }
  const suffixes = new Map<CslItem, string>();
  for (const group of sameWork.values()) {
    if (group.length > 1) group.forEach((item, index) => suffixes.set(item, String.fromCharCode(97 + index % 26)));
  }
  const year = (item: CslItem) => {
    const suffix = suffixes.get(item) ?? "";
    return cslYear(item) ? `${cslYear(item)}${suffix}` : suffix ? `n.d.-${suffix}` : "n.d.";
  };
  const locatorText = (locator?: string) => {
    const value = locator?.trim();
    if (!value) return "";
    return /^\d[\d\s,–-]*$/.test(value) ? `, ${isRange(value) ? "pp." : "p."} ${pageRange(value)}` : `, ${value}`;
  };

  return {
    cite(cites, { narrative = false } = {}) {
      const known = cites.flatMap(cite => {
        const item = byId.get(cite.id);
        return item ? [{ item, locator: cite.locator }] : [];
      }).sort((a, b) => sorted.indexOf(a.item) - sorted.indexOf(b.item));
      // Works by the same authors share one name: (Smith, 2019, 2020).
      const groups = new Map<string, string[]>();
      for (const { item, locator } of known) {
        const authors = citedAuthors(item, ambiguous, narrative);
        groups.set(authors, [...groups.get(authors) ?? [], `${year(item)}${locatorText(locator)}`]);
      }
      const parts = [...groups].map(([authors, years]) => narrative ? `${authors} (${years.join(", ")})` : `${authors}, ${years.join(", ")}`);
      if (!parts.length) return "";
      return narrative ? parts.join("; ") : `(${parts.join("; ")})`;
    },
    label(id) {
      const item = byId.get(id);
      if (!item) return "";
      return creators(item).names.length ? `${citedAuthors(item, ambiguous, false)}, ${year(item)}` : year(item);
    },
    bibliography(ids) {
      const wanted = ids && new Set(ids);
      return sorted.filter(item => !wanted || wanted.has(item.id ?? "")).map(item => {
        const runs = entryRuns(item, suffixes.get(item) ?? "");
        return { id: item.id ?? "", runs, text: plain(runs), html: runsToHtml(runs) };
      });
    },
  };
}
