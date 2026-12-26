import type { CslDate, CslItem, CslName } from "./csl.ts";

export type BibtexEntry = { citationKey: string; csl: CslItem };

const typeFromBibtex: Record<string, string> = {
  article: "article-journal", book: "book", booklet: "book", inbook: "chapter", incollection: "chapter",
  inproceedings: "paper-conference", conference: "paper-conference", techreport: "report", report: "report",
  phdthesis: "thesis", mastersthesis: "thesis", thesis: "thesis", online: "webpage", electronic: "webpage",
  unpublished: "manuscript",
};
const typeToBibtex: Record<string, string> = {
  "article-journal": "article", "article-magazine": "article", "article-newspaper": "article", book: "book",
  chapter: "incollection", "paper-conference": "inproceedings", report: "techreport", thesis: "phdthesis",
  webpage: "online", "post-weblog": "online", manuscript: "unpublished",
};
const monthNames = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const accents: Record<string, string> = { "'": "\u0301", "`": "\u0300", "^": "\u0302", "\"": "\u0308", "~": "\u0303", "=": "\u0304", ".": "\u0307", u: "\u0306", v: "\u030C", H: "\u030B", c: "\u0327", k: "\u0328", r: "\u030A" };
const symbols: Record<string, string> = { ss: "ß", o: "ø", O: "Ø", l: "ł", L: "Ł", ae: "æ", AE: "Æ", oe: "œ", OE: "Œ", aa: "å", AA: "Å", i: "i", j: "j", textendash: "–", textemdash: "\u2014", textbackslash: "\\", textasciitilde: "~", textasciicircum: "^" };

/** LaTeX markup to the Unicode it stands for. */
function decode(value: string) {
  return value
    .replace(/\\([`'^"~=.])\s*(?:\{\\?([A-Za-z])\}|\\?([A-Za-z]))|\\([uvHckr])(?:\s*\{\\?([A-Za-z])\}|\s+([A-Za-z]))/g,
      (_, mark, a, b, letter, c, d) => `${a ?? b ?? c ?? d}${accents[mark ?? letter]}`)
    .replace(/\\([A-Za-z]+)(?:\{\}|\s+|(?![A-Za-z]))/g, (all, name) => symbols[name] ?? all)
    .replace(/---/g, "\u2014").replace(/--/g, "–")
    .replace(/(?<!\\)~/g, " ")
    .replace(/\\([&%$#_{}])|[{}]/g, (_, escaped) => escaped ?? "")
    .replace(/\s+/g, " ").trim().normalize("NFC");
}

/** Splits at `separator` outside braces. */
function splitTopLevel(value: string, separator: RegExp) {
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "{") depth++;
    else if (value[i] === "}") depth--;
    else if (depth === 0) {
      const match = separator.exec(value.slice(i));
      if (match?.index === 0) {
        parts.push(value.slice(start, i));
        i += match[0].length - 1;
        start = i + 1;
      }
    }
  }
  parts.push(value.slice(start));
  return parts.map(part => part.trim()).filter(Boolean);
}

function parseNames(value: string): CslName[] {
  return splitTopLevel(value, /^\s+and\s+/i).filter(name => name !== "others").map(name => {
    // A wholly braced name is an organisation and is never split.
    if (name.startsWith("{") && name.endsWith("}")) return { literal: decode(name) };
    const commas = splitTopLevel(name, /^,/);
    if (commas.length > 1) {
      const [family, ...rest] = commas;
      const given = rest.pop()!;
      return { family: decode(family), given: decode(given), ...(rest.length ? { suffix: decode(rest[0]) } : {}) };
    }
    const words = splitTopLevel(name, /^\s+/);
    if (words.length < 2) return { literal: decode(name) };
    // "Ludwig van Beethoven": the lowercase particle starts the family name.
    const particle = words.findIndex((word, index) => index > 0 && /^[a-z]/.test(word));
    const split = particle > 0 ? particle : words.length - 1;
    return { family: decode(words.slice(split).join(" ")), given: decode(words.slice(0, split).join(" ")) };
  });
}

/** Reads `name = value` pairs, braced, quoted, numeric or @string names. */
function parseFields(body: string, strings: Map<string, string>) {
  const fields = new Map<string, string>();
  for (const pair of splitTopLevel(body.replace(/"((?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}|\\.|[^"\\{}])*)"/g, "{$1}"), /^,/)) {
    const equals = pair.indexOf("=");
    if (equals < 0) continue;
    const value = splitTopLevel(pair.slice(equals + 1), /^#/).map(part =>
      part.startsWith("{") && part.endsWith("}") ? part.slice(1, -1) : strings.get(part.toLowerCase()) ?? part).join("");
    fields.set(pair.slice(0, equals).trim().toLowerCase(), value);
  }
  return fields;
}

function parseDate(fields: Map<string, string>): CslDate | undefined {
  const date = fields.get("date") && /^(\d{4})(?:-(\d\d?))?(?:-(\d\d?))?/.exec(decode(fields.get("date")!));
  if (date) return { "date-parts": [date.slice(1).filter(Boolean).map(Number)] };
  const year = decode(fields.get("year") ?? "");
  if (!year) return;
  if (!/^\d{4}$/.test(year)) return { literal: year };
  const month = decode(fields.get("month") ?? "").toLowerCase();
  const number = monthNames.indexOf(month.slice(0, 3)) + 1 || Number(month);
  return { "date-parts": [number >= 1 && number <= 12 ? [Number(year), number] : [Number(year)]] };
}

/** Every entry in pasted BibTeX. Throws when there is none or one is unclosed. */
export function parseBibtex(source: string): BibtexEntry[] {
  const strings = new Map<string, string>();
  const entries: BibtexEntry[] = [];
  const start = /@\s*([A-Za-z]+)\s*([{(])/g;
  for (let match = start.exec(source); match; match = start.exec(source)) {
    const type = match[1].toLowerCase();
    const closing = match[2] === "{" ? "}" : ")";
    let depth = 0, end = start.lastIndex;
    for (; end < source.length; end++) {
      if (source[end] === "\\") end++;
      else if (source[end] === "{") depth++;
      else if (source[end] === "}" && depth) depth--;
      else if (source[end] === closing && !depth) break;
    }
    if (end >= source.length) throw new Error("A BibTeX entry is missing its closing brace.");
    const body = source.slice(start.lastIndex, end);
    start.lastIndex = end + 1;
    if (type === "comment" || type === "preamble") continue;
    if (type === "string") {
      for (const [name, value] of parseFields(body, strings)) strings.set(name, value);
      continue;
    }
    const comma = body.indexOf(",");
    if (comma < 0) continue;
    const fields = parseFields(body.slice(comma + 1), strings);
    const text = (...names: string[]) => names.map(name => decode(fields.get(name) ?? "")).find(Boolean);
    const url = (fields.get("url") ?? /\\url\{([^}]*)\}/.exec(fields.get("howpublished") ?? "")?.[1] ?? "").replace(/\\([%#&_])/g, "$1").trim();
    const cslType = typeFromBibtex[type] ?? (url ? "webpage" : "document");
    const csl: CslItem = { type: cslType };
    const set = (key: string, value: unknown) => { if (value && (!Array.isArray(value) || value.length)) csl[key] = value; };
    set("title", [text("title"), text("subtitle")].filter(Boolean).join(": "));
    set("author", parseNames(fields.get("author") ?? ""));
    set("editor", parseNames(fields.get("editor") ?? ""));
    set("issued", parseDate(fields));
    set("container-title", text("journal", "journaltitle", "booktitle"));
    set("publisher", text("publisher", "school", "institution", "organization"));
    set("publisher-place", text("address", "location"));
    set("volume", text("volume"));
    set(cslType === "report" ? "number" : "issue", text("number", "issue"));
    set("page", text("pages")?.replace(/–/g, "-"));
    set("edition", text("edition"));
    set("genre", text("type") ?? (type === "phdthesis" ? "Doctoral dissertation" : type === "mastersthesis" ? "Master’s thesis" : undefined));
    set("DOI", (fields.get("doi") ?? "").replace(/\\([%#&_])/g, "$1").trim());
    set("URL", url);
    set("ISBN", text("isbn"));
    set("ISSN", text("issn"));
    set("abstract", text("abstract"));
    entries.push({ citationKey: body.slice(0, comma).trim(), csl });
  }
  if (!entries.length) throw new Error("No BibTeX entry found.");
  return entries;
}

const escape = (value: string) => value.replace(/[\\{}&%$#_~^]/g, char =>
  char === "\\" ? "\\textbackslash{}" : char === "~" ? "\\textasciitilde{}" : char === "^" ? "\\textasciicircum{}" : `\\${char}`);
const bibtexName = (name: CslName) => {
  if (name.literal) return `{${escape(name.literal)}}`;
  if (!name.given) return `{${escape(name.family ?? "")}}`;
  return [name.family ?? "", ...(name.suffix ? [name.suffix] : []), name.given].map(escape).join(", ");
};

export function toBibtex(entries: BibtexEntry[]): string {
  return entries.map(({ citationKey, csl }) => {
    const type = csl.type === "thesis" && /master/i.test(csl.genre ?? "") ? "mastersthesis" : typeToBibtex[csl.type ?? ""] ?? "misc";
    const [year, month] = csl.issued?.["date-parts"]?.[0] ?? [csl.issued?.literal];
    const container = type === "article" ? "journal" : "booktitle";
    const publisher = type.endsWith("thesis") ? "school" : type === "techreport" ? "institution" : "publisher";
    const text = (value: unknown) => value === undefined || value === "" ? "" : escape(String(value));
    const fields: [string, string][] = [
      // The extra braces keep a title's capitals in every BibTeX style.
      ["title", csl.title ? `{${escape(csl.title)}}` : ""],
      ["author", (csl.author ?? []).map(bibtexName).join(" and ")],
      ["editor", (csl.editor ?? []).map(bibtexName).join(" and ")],
      [container, text(csl["container-title"])],
      ["year", text(year)],
      ["month", month ? monthNames[Number(month) - 1] ?? "" : ""],
      ["volume", text(csl.volume)],
      ["number", text(csl.issue ?? csl.number)],
      ["pages", text(csl.page).replace(/\s*[-–]+\s*/g, "--")],
      ["edition", text(csl.edition)],
      [publisher, text(csl.publisher)],
      ["address", text(csl["publisher-place"])],
      ["doi", csl.DOI ?? ""],
      ["url", csl.URL ?? ""],
      ["isbn", text(csl.ISBN)],
      ["issn", text(csl.ISSN)],
      ["abstract", text(csl.abstract)],
    ];
    const lines = fields.filter(([, value]) => value)
      .map(([name, value]) => `  ${name} = ${name === "month" ? value : `{${value}}`},`);
    return `@${type}{${citationKey},\n${lines.join("\n")}\n}\n`;
  }).join("\n");
}
