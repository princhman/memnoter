import JSZip from "jszip";
import type { CitationStyle, CslItem, CslName, ModuleReference } from "./reference-adapter";

// Word keeps its sources in a customXml part with the bibliography schema
// (ECMA-376 Part 1, §22.6). CITATION and BIBLIOGRAPHY fields name sources by
// their b:Tag. Folio copies the part through saves untouched; this module adds
// the sources our citations name and reads Word's own back for formatting.

export const BIBLIOGRAPHY_NS = "http://schemas.openxmlformats.org/officeDocument/2006/bibliography";
const CUSTOM_XML_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml";
const CUSTOM_XML_PROPS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps";
const CUSTOM_XML_PROPS_TYPE = "application/vnd.openxmlformats-officedocument.customXmlProperties+xml";

const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unescape = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** A Word source tag: letters, digits and underscores, as Word's own dialog writes them. */
export function wordTag(citationKey: string) { return citationKey.replace(/[^A-Za-z0-9_]/g, "_") || "Source"; }

export function citationInstruction(tags: string[]) {
  return ` CITATION ${tags[0]} \\l 1033 ${tags.slice(1).map(tag => ` \\m ${tag}`).join("")}`.replace(/\s+$/, " ");
}
/** Tags a CITATION instruction names, first source then each \m. */
export function citationTags(instruction: string) {
  const match = /^\s*CITATION\s+(\S+)/i.exec(instruction);
  if (!match) return [];
  return [match[1], ...Array.from(instruction.matchAll(/\\m\s+(\S+)/g), found => found[1])];
}

const SOURCE_TYPES: Record<string, string> = {
  book: "Book", chapter: "BookSection", "article-journal": "JournalArticle", "article-magazine": "ArticleInAPeriodical",
  "article-newspaper": "ArticleInAPeriodical", "paper-conference": "ConferenceProceedings", report: "Report",
  thesis: "Report", webpage: "InternetSite", "post-weblog": "InternetSite", "post": "InternetSite", dataset: "ElectronicSource",
};
const CSL_TYPES: Record<string, string> = {
  Book: "book", BookSection: "chapter", JournalArticle: "article-journal", ArticleInAPeriodical: "article-magazine",
  ConferenceProceedings: "paper-conference", Report: "report", InternetSite: "webpage", DocumentFromInternetSite: "webpage",
};
const CONTAINER: Record<string, string> = {
  JournalArticle: "JournalName", BookSection: "BookTitle", ArticleInAPeriodical: "PeriodicalTitle",
  ConferenceProceedings: "ConferenceName", InternetSite: "InternetSiteTitle",
};

function nameList(names: CslName[]) {
  const corporate = names.length === 1 && names[0].literal;
  if (corporate) return `<b:Corporate>${escape(corporate)}</b:Corporate>`;
  return `<b:NameList>${names.map(name => `<b:Person>${name.family || name.literal ? `<b:Last>${escape(name.family ?? name.literal ?? "")}</b:Last>` : ""}${name.given ? `<b:First>${escape(name.given)}</b:First>` : ""}</b:Person>`).join("")}</b:NameList>`;
}

function guid(seed: string) {
  let hash = 0x811c9dc5;
  const hex = Array.from({ length: 4 }, (_, round) => {
    for (const char of `${round}${seed}`) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
    return hash.toString(16).toUpperCase().padStart(8, "0");
  }).join("");
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}}`;
}

/** One b:Source element for a CSL item. */
export function wordSource(tag: string, item: CslItem) {
  const type = SOURCE_TYPES[item.type ?? ""] ?? "Misc";
  const date = item.issued?.["date-parts"]?.[0] ?? [];
  const element = (name: string, value: unknown) => value === undefined || value === null || value === "" ? "" : `<b:${name}>${escape(String(value))}</b:${name}>`;
  const people = [item.author?.length ? `<b:Author>${nameList(item.author)}</b:Author>` : "",
    item.editor?.length ? `<b:Editor>${nameList(item.editor)}</b:Editor>` : ""].join("");
  return `<b:Source><b:Tag>${escape(tag)}</b:Tag><b:SourceType>${type}</b:SourceType><b:Guid>${guid(tag)}</b:Guid>`
    + (people ? `<b:Author>${people}</b:Author>` : "")
    + element("Title", item.title) + element(CONTAINER[type] ?? "PeriodicalTitle", item["container-title"])
    + element("Year", date[0] ?? item.issued?.literal) + element("Month", date[1]) + element("Day", date[2])
    + element("Publisher", item.publisher) + element("City", item["publisher-place"]) + element("Volume", item.volume)
    + element("Issue", item.issue) + element("Pages", item.page) + element("Edition", item.edition)
    + element("DOI", item.DOI) + element("URL", item.URL) + "</b:Source>";
}

const child = (xml: string, name: string) => {
  const match = new RegExp(`<b:${name}>([\\s\\S]*?)</b:${name}>`).exec(xml);
  return match ? unescape(match[1]) : undefined;
};
function names(xml: string | undefined): CslName[] {
  if (!xml) return [];
  const corporate = child(xml, "Corporate");
  if (corporate) return [{ literal: corporate }];
  return Array.from(xml.matchAll(/<b:Person>([\s\S]*?)<\/b:Person>/g), ([, person]) => ({ family: child(person, "Last"), given: [child(person, "First"), child(person, "Middle")].filter(Boolean).join(" ") || undefined }));
}
const roles = (xml: string, role: string) => {
  const match = new RegExp(`<b:Author>[\\s\\S]*?<b:${role}>([\\s\\S]*?)</b:${role}>`).exec(xml);
  return match ? match[1] : undefined;
};

/** Word's own sources in the package, by tag, as CSL items. */
export function parseWordSources(xml: string) {
  const sources = new Map<string, CslItem>();
  for (const [, source] of xml.matchAll(/<b:Source>([\s\S]*?)<\/b:Source>/g)) {
    const tag = child(source, "Tag");
    if (!tag) continue;
    const type = child(source, "SourceType") ?? "Misc";
    const year = child(source, "Year");
    const author = names(roles(source, "Author"));
    const editor = names(roles(source, "Editor"));
    sources.set(tag, {
      id: tag, type: CSL_TYPES[type] ?? "document", title: child(source, "Title"),
      ...(author.length ? { author } : {}), ...(editor.length ? { editor } : {}),
      ...(year ? { issued: /^\d+$/.test(year) ? { "date-parts": [[Number(year)]] } : { literal: year } } : {}),
      "container-title": child(source, CONTAINER[type] ?? "PeriodicalTitle"), publisher: child(source, "Publisher"),
      "publisher-place": child(source, "City"), volume: child(source, "Volume"), issue: child(source, "Issue"),
      page: child(source, "Pages"), DOI: child(source, "DOI"), URL: child(source, "URL"),
    });
  }
  return sources;
}

const isSourcesPart = (xml: string) => /<b:Sources\b/.test(xml) || new RegExp(`<Sources[^>]*xmlns="${BIBLIOGRAPHY_NS}"`).test(xml);

async function sourcesPart(zip: JSZip) {
  for (const name of Object.keys(zip.files)) {
    if (!/^customXml\/item\d+\.xml$/.test(name)) continue;
    const xml = await zip.file(name)!.async("string");
    if (isSourcesPart(xml)) return { name, xml };
  }
}

/** Word's own sources of a .docx, by tag. */
export async function readWordSources(bytes: ArrayBuffer | Uint8Array) {
  const part = await sourcesPart(await JSZip.loadAsync(bytes));
  return part ? parseWordSources(part.xml) : new Map<string, CslItem>();
}

/**
 * Adds a b:Source for every module reference a CITATION field names that the
 * package's sources lack, creating the sources part when there is none. Word's
 * own sources stay as they are. Returns the input when nothing is missing.
 */
/**
 * Word's own bibliography style for each citation style, as Word writes it on
 * b:Sources. Word has no Vancouver style, so that leaves Word's choice alone.
 */
const WORD_STYLES: Partial<Record<CitationStyle, { file: string; name: string; version: string }>> = {
  apa: { file: "\\APASixthEditionOfficeOnline.xsl", name: "APA", version: "6" },
  mla: { file: "\\MLASeventhEditionOfficeOnline.xsl", name: "MLA", version: "7" },
  chicago: { file: "\\Chicago.xsl", name: "Chicago", version: "16" },
  harvard: { file: "\\HarvardAnglia2008OfficeOnline.xsl", name: "Harvard - Anglia", version: "2008" },
  ieee: { file: "\\IEEE2006OfficeOnline.xsl", name: "IEEE", version: "2006" },
};
function withWordStyle(xml: string, style: CitationStyle) {
  const word = WORD_STYLES[style];
  if (!word) return xml;
  return xml.replace(/<(b:)?Sources\b[^>]*?(\/?)>/, (tag, prefix: string | undefined, selfClosing: string) => {
    let attributes = tag.slice(`<${prefix ?? ""}Sources`.length, tag.length - 1 - selfClosing.length);
    for (const [name, value] of [["SelectedStyle", word.file], ["StyleName", word.name], ["Version", word.version]]) {
      const pattern = new RegExp(`\\s${name}="[^"]*"`);
      attributes = pattern.test(attributes) ? attributes.replace(pattern, ` ${name}="${escape(value)}"`) : ` ${name}="${escape(value)}"${attributes}`;
    }
    return `<${prefix ?? ""}Sources${attributes}${selfClosing}>`;
  });
}

export async function withWordSources(bytes: ArrayBuffer, references: ModuleReference[], style: CitationStyle = "apa"): Promise<ArrayBuffer> {
  if (!references.length) return bytes;
  const zip = await JSZip.loadAsync(bytes);
  const documentXml = await zip.file("word/document.xml")?.async("string");
  if (!documentXml) return bytes;
  const cited = new Set<string>();
  for (const [, text] of documentXml.matchAll(/<w:instrText[^>]*>([^<]*)<\/w:instrText>/g)) for (const tag of citationTags(unescape(text))) cited.add(tag);
  for (const [, text] of documentXml.matchAll(/w:instr="([^"]*)"/g)) for (const tag of citationTags(unescape(text))) cited.add(tag);
  if (!cited.size) return bytes;
  const part = await sourcesPart(zip);
  const present = new Set(part ? parseWordSources(part.xml).keys() : []);
  const added = references.map(reference => ({ tag: wordTag(reference.citationKey), csl: reference.csl }))
    .filter(({ tag }, index, all) => cited.has(tag) && !present.has(tag) && all.findIndex(other => other.tag === tag) === index)
    .map(({ tag, csl }) => wordSource(tag, csl)).join("");
  const styled = part && withWordStyle(part.xml, style);
  if (!added && (!part || styled === part.xml)) return bytes;
  if (part) {
    const closing = part.xml.lastIndexOf("</b:Sources>") >= 0 ? "</b:Sources>" : "</Sources>";
    const at = part.xml.lastIndexOf(closing);
    const xml = !added ? part.xml : /<b:Sources[^>]*\/>/.test(part.xml) ? part.xml.replace(/<b:Sources([^>]*)\/>/, `<b:Sources$1>${added}</b:Sources>`)
      : part.xml.slice(0, at) + added + part.xml.slice(at);
    zip.file(part.name, withWordStyle(xml, style));
  } else {
    let index = 1;
    while (zip.file(`customXml/item${index}.xml`) || zip.file(`customXml/itemProps${index}.xml`)) index++;
    zip.file(`customXml/item${index}.xml`, withWordStyle(`<?xml version="1.0" standalone="yes"?>\n<b:Sources SelectedStyle="\\APASixthEditionOfficeOnline.xsl" StyleName="APA" Version="6" xmlns:b="${BIBLIOGRAPHY_NS}" xmlns="${BIBLIOGRAPHY_NS}">${added}</b:Sources>`, style));
    zip.file(`customXml/itemProps${index}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<ds:datastoreItem ds:itemID="${guid(`memnoter-sources-${index}`)}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${BIBLIOGRAPHY_NS}"/></ds:schemaRefs></ds:datastoreItem>`);
    zip.file(`customXml/_rels/item${index}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${CUSTOM_XML_PROPS_REL}" Target="itemProps${index}.xml"/></Relationships>`);
    const types = await zip.file("[Content_Types].xml")?.async("string");
    if (types && !types.includes(`/customXml/itemProps${index}.xml`)) zip.file("[Content_Types].xml", types.replace("</Types>", `<Override PartName="/customXml/itemProps${index}.xml" ContentType="${CUSTOM_XML_PROPS_TYPE}"/></Types>`));
    const relsName = "word/_rels/document.xml.rels";
    const rels = await zip.file(relsName)?.async("string") ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;
    let id = 1;
    while (rels.includes(`Id="rId${id}"`)) id++;
    zip.file(relsName, rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="rId${id}" Type="${CUSTOM_XML_REL}" Target="../customXml/item${index}.xml"/></Relationships>`));
  }
  // JSZip reuses the stored compressed bytes of every part it did not touch.
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}
