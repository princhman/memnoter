/** Name, number and punctuation helpers shared by the citation styles. */
import { cslYear, type CslItem, type CslName } from "./csl.ts";

export type Run = { text: string; italic?: boolean };

export const familyName = (name: CslName) => name.family ?? name.literal ?? name.given ?? "";
export const initialList = (given: string) => given.trim().split(/\s+/).filter(Boolean)
  .map(part => part.split("-").filter(Boolean).map(piece => `${[...piece][0].toUpperCase()}.`).join("-"));
export const initials = (given: string) => initialList(given).join(" ");

/** The people an entry is filed under: authors, else the editors of the work. */
export function creators(item: CslItem) {
  if (item.author?.length) return { names: item.author, editors: false };
  return { names: item.editor ?? [], editors: !!item.editor?.length };
}

/** "A", "A and B", "A, B, and C" (the serial comma is optional). */
export function list(names: string[], and = "and", serialComma = true) {
  if (names.length < 2) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} ${and} ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}${serialComma ? "," : ""} ${and} ${names[names.length - 1]}`;
}

export const titleOf = (item: CslItem) => item.title?.trim() || "Untitled";
const ended = (text: string) => /[.?!]["”’]?$/.test(text);
export const sentence = (text: string) => ended(text) ? text : `${text}.`;
/** A title in quotation marks with its punctuation inside them. */
export const quoted = (title: string, mark = ".") => `“${/[.?!]$/.test(title) ? title : title + mark}”`;
export const pageRange = (pages: string) => pages.replace(/\s*-+\s*/g, "–");
export const isRange = (pages: string) => /[-–,]/.test(pages);
/** "p. 4" or "pp. 4–6"; a locator that isn't a page number stays as typed. */
export function pageLocator(locator: string | undefined) {
  const value = locator?.trim();
  if (!value) return "";
  return /^\d[\d\s,–-]*$/.test(value) ? `${isRange(value) ? "pp." : "p."} ${pageRange(value)}` : value;
}
export const pagesText = (pages: string) => `${isRange(pages) ? "pp." : "p."} ${pages}`;

export function ordinal(edition: string | number) {
  const number = Number(edition);
  if (!Number.isInteger(number)) return String(edition);
  const suffix = number % 100 >= 11 && number % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][number % 10] ?? "th";
  return `${number}${suffix}`;
}

export const doiName = (doi: string) => doi.replace(/^https?:\/\/(dx\.)?doi\.org\//i, "");
export const linkOf = (item: CslItem) => item.DOI ? `https://doi.org/${doiName(item.DOI)}` : item.URL;

/** Ends the last run with a period, without doubling one. */
export function close(runs: Run[]) {
  const last = runs[runs.length - 1];
  if (last && !ended(last.text)) runs.push({ text: "." });
  return runs;
}

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The stored date's parts, month spelled out. */
export function dateParts(item: CslItem) {
  const [, month, day] = item.issued?.["date-parts"]?.[0] ?? [];
  return { year: cslYear(item), month: months[Number(month) - 1], day: day ? Number(day) : undefined };
}

/**
 * The day a web source was read, which styles cite when the address is all
 * there is to find it by: no DOI, and often no date.
 */
export function retrieved(item: CslItem) {
  const [year, month, day] = item.accessed?.["date-parts"]?.[0] ?? [];
  const name = months[Number(month) - 1];
  return !item.DOI && item.URL && year && name && day ? { year: String(year), month: name, day: Number(day) } : undefined;
}

export const isWeb = (item: CslItem) => item.type === "webpage" || item.type === "post-weblog";

/** Works whose title is the thing itself, set in italics. */
export const standalone = new Set(["book", "webpage", "post-weblog", "report", "thesis", "manuscript", "document"]);
export const dated = new Set(["webpage", "post-weblog", "article-magazine", "article-newspaper"]);
export const isChapter = (item: CslItem) => item.type === "chapter"
  || item.type === "paper-conference" && !!item["container-title"] && !!(item.editor?.length || item.publisher);
