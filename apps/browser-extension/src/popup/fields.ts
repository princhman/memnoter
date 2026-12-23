// The popup's text fields to and from CSL-JSON.
import { parseDate, parseName } from "../extract/values.ts";
import type { CslDate, CslItem, CslName } from "../types.ts";

export const TEXT_FIELDS = ["title", "container-title", "publisher", "volume", "issue", "page", "DOI", "ISBN", "URL"] as const;

export const formatName = (name: CslName) => name.literal ?? [name.family, name.given].filter(Boolean).join(", ");

export const formatDate = (date?: CslDate) =>
  date?.["date-parts"][0]?.map((part, index) => String(part).padStart(index ? 2 : 4, "0")).join("-") ?? "";

export function formValues(csl: CslItem): Record<string, string> {
  return {
    ...Object.fromEntries(TEXT_FIELDS.map((key) => [key, csl[key] ?? ""])),
    type: csl.type,
    author: (csl.author ?? []).map(formatName).join("\n"),
    issued: formatDate(csl.issued),
    accessed: formatDate(csl.accessed),
  };
}

/** The extracted item with the user's corrections applied. */
export function fromValues(original: CslItem, values: Record<string, string>): CslItem {
  const csl: CslItem = { ...original, type: values.type };
  for (const key of TEXT_FIELDS) {
    const value = values[key]?.trim();
    if (value) csl[key] = value;
    else delete csl[key];
  }
  // An unedited line keeps the name as it was read, organisation or person.
  const known = new Map((original.author ?? []).map((name) => [formatName(name), name]));
  const author = (values.author ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => known.get(line) ?? parseName(line))
    .filter((name): name is CslName => !!name);
  if (author.length) csl.author = author;
  else delete csl.author;
  for (const key of ["issued", "accessed"] as const) {
    const text = values[key]?.trim();
    if (!text) delete csl[key];
    else if (text !== formatDate(original[key])) csl[key] = parseDate(text) ?? original[key];
  }
  csl.id = csl.DOI ?? csl.URL ?? original.id;
  return csl;
}
