/** How each citation style writes an entry and an in-text citation. */
import { cslYear, type CslItem, type CslName } from "./csl.ts";
import {
  close, creators, dateParts, dated, doiName, familyName, initialList, initials, isChapter, linkOf, list, ordinal,
  pageLocator, pageRange, pagesText, quoted, retrieved, isWeb, sentence, standalone, titleOf, type Run,
} from "./text.ts";

export type CitationStyle = "apa" | "mla" | "chicago" | "harvard" | "ieee" | "vancouver";
export const CITATION_STYLES: { id: CitationStyle; label: string }[] = [
  { id: "apa", label: "APA 7" },
  { id: "mla", label: "MLA 9" },
  { id: "chicago", label: "Chicago author-date" },
  { id: "harvard", label: "Harvard" },
  { id: "ieee", label: "IEEE" },
  { id: "vancouver", label: "Vancouver" },
];
export const isCitationStyle = (value: unknown): value is CitationStyle => CITATION_STYLES.some(style => style.id === value);

/** One work of an in-text citation, with what telling it apart needs. */
export type Cited = {
  item: CslItem;
  /** The first author's surname is shared, so initials are written too. */
  ambiguous: boolean;
  /** The year with its 2024a suffix. */
  year: string;
  /** The same authors have another work here. */
  repeated: boolean;
  /** Place in a numbered list. */
  number: number;
  locator?: string;
};

type Style = {
  numeric?: boolean;
  /** Same author: order by title before year. */
  byTitle?: boolean;
  entry(item: CslItem, suffix: string, number: number): Run[];
  cite(cited: Cited[], narrative: boolean): string;
};

const join = (...parts: (Run[] | string | undefined | false)[]): Run[] => parts.flatMap(part =>
  !part ? [] : typeof part === "string" ? [{ text: part }] : part);
/** Text of the pieces that are there, separated and ended with a period. */
const clause = (pieces: (Run[] | string | undefined | false)[], separator = ", ") => {
  const runs: Run[] = [];
  for (const piece of pieces) {
    const next = join(piece);
    if (!next.length) continue;
    if (runs.length) runs.push({ text: separator });
    runs.push(...next);
  }
  return runs.length ? close(runs) : runs;
};
const italic = (text: string): Run[] => [{ text, italic: true }];
const spaced = (...parts: Run[][]) => parts.filter(part => part.length).flatMap((part, index) => index ? [{ text: " " }, ...part] : part);
const edition = (item: CslItem, word = "ed.") => item.edition ? `${ordinal(item.edition)} ${word}` : "";

/** The surnames an in-text citation names: "A", "A and B" or "A et al." from `limit` on. */
function shortAuthors(cited: Cited, and: string, limit: number, serialComma = false) {
  const { names } = creators(cited.item);
  const short = (name: CslName, index: number) => cited.ambiguous && !index && name.given
    ? `${initials(name.given)} ${familyName(name)}` : familyName(name);
  if (names.length >= limit) return `${short(names[0], 0)} et al.`;
  return list(names.map(short), and, serialComma);
}
/** A work with no one to name goes by its title. */
const titleKey = (item: CslItem) => standalone.has(item.type ?? "") ? titleOf(item) : `“${titleOf(item)}”`;
const authorKey = (cited: Cited, and: string, limit: number, serialComma?: boolean) =>
  creators(cited.item).names.length ? shortAuthors(cited, and, limit, serialComma) : titleKey(cited.item);

/** Author-year styles: works by the same authors share one name. */
function authorYear({ and, limit, comma, serialComma }: { and: string; limit: number; comma: string; serialComma?: boolean }) {
  return (cited: Cited[], narrative: boolean) => {
    const groups = new Map<string, string[]>();
    for (const work of cited) {
      const authors = authorKey(work, narrative && and === "&" ? "and" : and, limit, serialComma);
      const page = pageLocator(work.locator);
      // Chicago drops the "p.": (Smith 2024, 12).
      const shown = comma ? page : page.replace(/^pp?\. /, "");
      groups.set(authors, [...groups.get(authors) ?? [], `${work.year}${shown ? `, ${shown}` : ""}`]);
    }
    const parts = [...groups].map(([authors, years]) => narrative ? `${authors} (${years.join(", ")})` : `${authors}${comma} ${years.join(", ")}`);
    if (!parts.length) return "";
    return narrative ? parts.join("; ") : `(${parts.join("; ")})`;
  };
}

// APA 7

function apaDate(item: CslItem, suffix: string) {
  const { year, month, day } = dateParts(item);
  if (!year) return suffix ? `n.d.-${suffix}` : "n.d.";
  const detail = dated.has(item.type ?? "") && month ? `, ${month}${day ? ` ${day}` : ""}` : "";
  return `${year}${suffix}${detail}`;
}

const apaName = (name: CslName) => !name.family || !name.given ? familyName(name)
  : `${name.family}, ${initials(name.given)}${name.suffix ? `, ${name.suffix}` : ""}`;
const apaDirect = (name: CslName) => name.family && name.given ? `${initials(name.given)} ${name.family}` : familyName(name);
// Two authors in a reference keep the comma: "A, & B".
const apaNames = (names: string[]) => names.length === 2 ? names.join(", & ") : list(names, "&");

function apaTitle(item: CslItem, italics: boolean): Run[] {
  const runs: Run[] = [{ text: titleOf(item), italic: italics }];
  let note = "";
  if (item.type === "book") note = edition(item);
  else if (item.type === "report" && item.number) note = `${item.genre ?? "Report"} No. ${item.number}`;
  else if (item.type === "thesis") note = [item.genre ?? "Thesis", item.publisher].filter(Boolean).join(", ");
  if (note) runs.push({ text: item.type === "thesis" ? ` [${note}]` : ` (${note})` });
  return runs;
}

/** Everything after the authors, date and title. */
function apaSource(item: CslItem): Run[] {
  const container = item["container-title"]?.trim();
  const pages = item.page ? pageRange(String(item.page)) : "";
  const runs: Run[] = [];
  if (isChapter(item)) {
    const editors = item.author?.length && item.editor?.length
      ? `${list(item.editor.map(apaDirect), "&")} (${item.editor.length > 1 ? "Eds." : "Ed."}), ` : "";
    const details = [edition(item), pages ? pagesText(pages) : ""].filter(Boolean).join(", ");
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
  let link = linkOf(item);
  const read = !cslYear(item) && retrieved(item);
  if (read) link = `Retrieved ${read.month} ${read.day}, ${read.year}, from ${link}`;
  if (link) runs.push({ text: runs.length ? ` ${link}` : link });
  return runs;
}

const apa: Style = {
  entry(item, suffix) {
    const { names, editors } = creators(item);
    const italics = standalone.has(item.type ?? "");
    const date: Run = { text: `(${apaDate(item, suffix)}).` };
    let head: Run[];
    if (names.length) {
      const listed = names.length > 20
        ? `${names.slice(0, 19).map(apaName).join(", ")}, . . . ${apaName(names[names.length - 1])}`
        : apaNames(names.map(apaName));
      const role = editors ? ` (${names.length > 1 ? "Eds." : "Ed."}).` : "";
      head = [{ text: `${role ? listed + role : sentence(listed)} ` }, date, { text: " " }, ...close(apaTitle(item, italics))];
    } else {
      head = [...close(apaTitle(item, italics)), { text: " " }, date];
    }
    return spaced(head, apaSource(item));
  },
  cite: authorYear({ and: "&", limit: 3, comma: "," }),
};

// MLA 9 and Chicago share their name order: "Last, First, and First Last".

const fullName = (name: CslName) => name.family && name.given ? `${name.given} ${name.family}${name.suffix ? ` ${name.suffix}` : ""}` : familyName(name);
const fullInverted = (name: CslName) => name.family && name.given ? `${name.family}, ${name.given}${name.suffix ? `, ${name.suffix}` : ""}` : familyName(name);
const invertedFirst = (names: CslName[]) => {
  const written = names.map((name, index) => index ? fullName(name) : fullInverted(name));
  // The first name's own comma needs another before "and".
  return written.length === 2 && written[0].includes(",") ? `${written[0]}, and ${written[1]}` : list(written);
};
const role = (names: unknown[]) => names.length > 1 ? "editors" : "editor";

const mlaMonths = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];
function mlaDate(item: CslItem) {
  const { year, day } = dateParts(item);
  if (!year) return "";
  const month = mlaMonths[Number(item.issued?.["date-parts"]?.[0]?.[1]) - 1];
  return [dated.has(item.type ?? "") ? [day, month].filter(Boolean).join(" ") : "", year].filter(Boolean).join(" ");
}

const mla: Style = {
  byTitle: true,
  entry(item) {
    const { names, editors } = creators(item);
    const container = item["container-title"]?.trim();
    const author = !names.length ? "" : (names.length > 2 ? `${fullInverted(names[0])}, et al.` : invertedFirst(names))
      + (editors ? `, ${role(names)}` : "");
    const title: Run[] = standalone.has(item.type ?? "")
      ? close(italic(titleOf(item))) : [{ text: quoted(titleOf(item)) }];
    const pages = item.page ? pagesText(pageRange(String(item.page))) : "";
    const chapterEditors = isChapter(item) && item.author?.length && item.editor?.length
      ? `edited by ${item.editor.length > 2 ? `${fullName(item.editor[0])} et al.` : list(item.editor.map(fullName))}` : "";
    // A publisher that is also the author or the container is not repeated.
    const publisher = item.publisher && item.publisher !== container ? item.publisher : "";
    const source = clause([
      !!container && italic(container),
      chapterEditors,
      edition(item),
      !!item.volume && `vol. ${item.volume}`,
      !!item.issue && `no. ${item.issue}`,
      (standalone.has(item.type ?? "") || isChapter(item) || !container) && publisher,
      mlaDate(item),
      pages,
    ]);
    const link = linkOf(item);
    const read = !cslYear(item) && retrieved(item);
    const month = read && mlaMonths[Number(item.accessed?.["date-parts"]?.[0]?.[1]) - 1];
    return spaced(author ? [{ text: sentence(author) }] : [], title, source, link ? [{ text: sentence(link) }] : [],
      read ? [{ text: `Accessed ${read.day} ${month} ${read.year}.` }] : []);
  },
  cite(cited, narrative) {
    const parts = cited.map(work => {
      const named = creators(work.item).names.length;
      const authors = authorKey(work, "and", 3);
      const short = work.repeated && named ? titleKey(work.item) : "";
      const page = pageLocator(work.locator).replace(/^pp?\. /, "");
      const rest = [short, page].filter(Boolean).join(" ");
      return { authors, rest, separator: short ? ", " : /^\d/.test(page) || !page ? " " : ", " };
    });
    if (!parts.length) return "";
    if (narrative) return parts.map(({ authors, rest }) => rest ? `${authors} (${rest})` : authors).join("; ");
    return `(${parts.map(({ authors, rest, separator }) => rest ? `${authors}${separator}${rest}` : authors).join("; ")})`;
  },
};

const chicago: Style = {
  entry(item, suffix) {
    const { names, editors } = creators(item);
    const container = item["container-title"]?.trim();
    const { year, month, day } = dateParts(item);
    const date = year ? `${year}${suffix}` : suffix ? `n.d.-${suffix}` : "n.d.";
    const listed = names.length > 6 ? `${fullInverted(names[0])}, ${names.slice(1, 3).map(fullName).join(", ")}, et al.` : names.length ? invertedFirst(names) : "";
    const author = listed && sentence(editors ? `${listed}, ${names.length > 1 ? "eds" : "ed"}` : listed);
    const title: Run[] = standalone.has(item.type ?? "") ? close(italic(titleOf(item))) : [{ text: quoted(titleOf(item)) }];
    const head = author ? [[{ text: author }], [{ text: sentence(date) }], title] : [title, [{ text: sentence(date) }]];
    const pages = item.page ? pageRange(String(item.page)) : "";
    let source: Run[];
    if (isChapter(item)) {
      const chapterEditors = item.author?.length && item.editor?.length ? `edited by ${list(item.editor.map(fullName))}` : "";
      source = spaced(
        container ? clause([join("In ", italic(container)), chapterEditors, pages]) : [],
        item.publisher ? [{ text: sentence(item.publisher) }] : [],
      );
    } else if (item.type === "webpage" || item.type === "post-weblog") {
      source = clause([container !== listed && container, month && `${month}${day ? ` ${day}` : ""}`]);
    } else if (container && !standalone.has(item.type ?? "")) {
      const numbers = [item.volume ? ` ${item.volume}` : "", item.issue ? ` (${item.issue})` : "", pages ? `${item.volume || item.issue ? ":" : ","} ${pages}` : ""].join("");
      source = close(join(italic(container), numbers));
    } else {
      source = clause([edition(item), item.type === "thesis" && (item.genre ?? "Thesis"), item.publisher]);
    }
    const link = linkOf(item);
    const read = !year && retrieved(item);
    return spaced(...head, source, read ? [{ text: `Accessed ${read.month} ${read.day}, ${read.year}.` }] : [],
      link ? [{ text: sentence(link) }] : []);
  },
  cite: authorYear({ and: "and", limit: 3, comma: "" }),
};

const tightName = (name: CslName) => !name.family || !name.given ? familyName(name) : `${name.family}, ${initialList(name.given).join("")}`;

const harvard: Style = {
  entry(item, suffix) {
    const { names, editors } = creators(item);
    const container = item["container-title"]?.trim();
    const { year } = dateParts(item);
    const date = `(${year ? `${year}${suffix}` : suffix ? `no date ${suffix}` : "no date"})`;
    const listed = names.length ? list(names.map(tightName), "and", false) : "";
    const author = listed && (editors ? `${listed} (${names.length > 1 ? "eds" : "ed."})` : listed);
    const own = standalone.has(item.type ?? "");
    const title: Run[] = own ? italic(titleOf(item)) : [{ text: `‘${titleOf(item)}’` }];
    const head = author ? join(`${author} ${date} `, title) : join(title, ` ${date}`);
    const pages = item.page ? pagesText(pageRange(String(item.page))) : "";
    let entry: Run[];
    if (isChapter(item)) {
      const chapterEditors = item.author?.length && item.editor?.length
        ? `${list(item.editor.map(apaDirect), "and", false)} (${item.editor.length > 1 ? "eds" : "ed."}) ` : "";
      entry = spaced(
        close(join(head, !!container && join(`, in ${chapterEditors}`, italic(container!)))),
        clause([edition(item, "edn"), item.publisher, pages]),
      );
    } else if (own) {
      const site = item.type === "webpage" || item.type === "post-weblog" ? "" : item.publisher ?? container;
      entry = spaced(close(head), clause([edition(item, "edn"), item.type === "thesis" && (item.genre ?? "Thesis"), site], ". "));
    } else {
      const issue = item.volume ? `${item.volume}${item.issue ? `(${item.issue})` : ""}` : item.issue ? `(${item.issue})` : "";
      // A work in no journal, such as a preprint, names its publisher instead.
      entry = clause([head, container ? italic(container) : item.publisher, issue, pages]);
    }
    const link = linkOf(item);
    const read = (isWeb(item) || !year) && retrieved(item);
    return link ? join(entry, ` Available at: ${link}${read ? ` (Accessed: ${read.day} ${read.month} ${read.year}).` : ""}`) : entry;
  },
  cite: authorYear({ and: "and", limit: 4, comma: "," }),
};

// The numbered styles.

const numbered = (open: string, shut: string, narrativeLimit: number) => (cited: Cited[], narrative: boolean) => {
  const sorted = [...cited].sort((a, b) => a.number - b.number);
  if (!sorted.length) return "";
  const marks = sorted.map(work => {
    const page = pageLocator(work.locator);
    return { work, mark: `${work.number}${page ? `, ${page}` : ""}` };
  });
  if (narrative) return marks.map(({ work, mark }) => `${authorKey(work, "and", narrativeLimit)} ${open}${mark}${shut}`).join("; ");
  // IEEE brackets each number; Vancouver shares one pair.
  if (open === "[") return marks.map(({ mark }) => `[${mark}]`).join(", ");
  return `${open}${marks.map(({ mark }) => mark).join(marks.some(({ work }) => work.locator) ? "; " : ", ")}${shut}`;
};

const ieeeName = (name: CslName) => name.family && name.given ? `${initials(name.given)} ${name.family}${name.suffix ? ` ${name.suffix}` : ""}` : familyName(name);

const ieee: Style = {
  numeric: true,
  entry(item, _suffix, number) {
    const { names, editors } = creators(item);
    const container = item["container-title"]?.trim();
    const { year, month, day } = dateParts(item);
    const listed = !names.length ? "" : names.length > 6 ? `${ieeeName(names[0])} et al.` : list(names.map(ieeeName));
    const author = listed && `${listed}${editors ? `, ${names.length > 1 ? "Eds." : "Ed."}` : ""}`;
    const own = standalone.has(item.type ?? "") && item.type !== "webpage" && item.type !== "post-weblog";
    const title: Run[] = own ? italic(titleOf(item)) : [{ text: quoted(titleOf(item), ",") }];
    const short = month && (month.length > 4 ? `${month.slice(0, month === "September" ? 4 : 3)}.` : month);
    const date = year && [short, short && day && dated.has(item.type ?? "") ? `${day},` : "", year].filter(Boolean).join(" ");
    const pages = item.page ? pagesText(pageRange(String(item.page))) : "";
    const read = (isWeb(item) || !year) && retrieved(item);
    const accessed = read ? `Accessed: ${read.month.length > 4 ? `${read.month.slice(0, read.month === "September" ? 4 : 3)}.` : read.month} ${read.day}, ${read.year}. ` : "";
    const link = item.DOI ? `doi: ${doiName(item.DOI)}.` : item.URL ? `${accessed}[Online]. Available: ${item.URL}` : "";
    const opening = join(`[${number}] `, author && `${author}, `);
    let body: Run[];
    if (own) {
      const chapterless = clause([edition(item), item.type === "thesis" && (item.genre ?? "Thesis"), item.publisher, date]);
      body = spaced(close(join(opening, title)), chapterless);
    } else {
      const rest = isChapter(item)
        ? [!!container && join("in ", italic(container!)),
          item.author?.length && item.editor?.length ? `${list(item.editor.map(ieeeName))}, ${item.editor.length > 1 ? "Eds." : "Ed."}` : "",
          item.publisher, date, pages]
        : [container ? italic(container) : item.publisher, !!item.volume && `vol. ${item.volume}`, !!item.issue && `no. ${item.issue}`, pages, date,
          !!item.DOI && `doi: ${doiName(item.DOI)}`];
      const tail = clause(rest);
      // The comma after a quoted title sits inside its quotes.
      body = spaced(join(opening, title), tail);
      if (!tail.length) body = join(opening, [{ text: quoted(titleOf(item)) }]);
    }
    const trailing = link && (own || isChapter(item) || !item.DOI);
    return trailing ? join(body, ` ${link}`) : body;
  },
  cite: numbered("[", "]", 3),
};

const vancouverName = (name: CslName) => name.family && name.given
  ? `${name.family} ${initialList(name.given).join("").replace(/[.-]/g, "")}` : familyName(name);

const vancouver: Style = {
  numeric: true,
  entry(item, _suffix, number) {
    const { names, editors } = creators(item);
    const container = item["container-title"]?.trim();
    const { year, month, day } = dateParts(item);
    const listed = !names.length ? "" : `${names.slice(0, 6).map(vancouverName).join(", ")}${names.length > 6 ? ", et al." : ""}`;
    const author = listed && sentence(editors ? `${listed}, ${role(names)}` : listed);
    const web = item.type === "webpage" || item.type === "post-weblog";
    const title = sentence(web ? `${titleOf(item)} [Internet]` : titleOf(item));
    const date = year ? [year, month?.slice(0, 3), month && day].filter(Boolean).join(" ") : "";
    const pages = item.page ? String(item.page).replace(/\s*[-–]+\s*/g, "-") : "";
    let source: string;
    if (isChapter(item)) {
      const chapterEditors = item.author?.length && item.editor?.length ? sentence(`${item.editor.map(vancouverName).join(", ")}, ${role(item.editor)}`) : "";
      const imprint = [item.publisher, date].filter(Boolean).join("; ");
      source = [`In: ${[chapterEditors, container && sentence(container)].filter(Boolean).join(" ")}`,
        imprint && sentence(imprint), pages && `p. ${pages}.`].filter(Boolean).join(" ");
    } else if (web || standalone.has(item.type ?? "")) {
      const imprint = [web ? container : item.publisher, date].filter(Boolean).join("; ");
      source = [edition(item) && sentence(edition(item)), imprint && sentence(imprint)].filter(Boolean).join(" ");
    } else {
      const numbers = `${item.volume ?? ""}${item.issue ? `(${item.issue})` : ""}${pages ? `:${pages}` : ""}`;
      const published = [date, numbers].filter(Boolean).join(numbers.startsWith(":") ? "" : ";");
      const journal = container || item.publisher;
      source = [journal && sentence(journal), published && sentence(published)].filter(Boolean).join(" ");
    }
    const read = (web || !year) && retrieved(item);
    const cited = read ? `[cited ${read.year} ${read.month.slice(0, 3)} ${read.day}]. ` : "";
    const link = item.DOI ? `doi: ${doiName(item.DOI)}` : item.URL ? `${cited}Available from: ${item.URL}` : "";
    return [{ text: [`${number}.`, author, title, source, link].filter(Boolean).join(" ") }];
  },
  cite: numbered("(", ")", 3),
};

export const styles: Record<CitationStyle, Style> = { apa, mla, chicago, harvard, ieee, vancouver };
