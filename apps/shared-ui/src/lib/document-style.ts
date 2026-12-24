import JSZip from "jszip";
import { isCitationStyle, type CitationStyle } from "@/lib/references/index.ts";

// A Word document or deck can keep its own citation style, overriding the one
// in Settings. It is a custom document property (File > Info > Properties in
// Word and PowerPoint), which both keep through their own saves.

const NAME = "MemnoterCitationStyle";
// Slides keep their citations as plain text, so a deck also records which
// references each of its citations names, in the order they were added:
// numeric styles number by it, and a style change rewrites them by it.
const CITATIONS = "MemnoterCitations";
const PART = "docProps/custom.xml";
const TYPE = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const propertyOf = (name: string) => new RegExp(`<property\\b[^>]*\\bname="${name}"[^>]*>[\\s\\S]*?</property>`);
const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unescapeXml = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const valueOf = (xml: string | undefined, name: string) => {
  const raw = xml?.match(propertyOf(name))?.[0].match(/<vt:lpwstr>([^<]*)<\/vt:lpwstr>/)?.[1];
  return raw === undefined ? undefined : unescapeXml(raw);
};

/** The references of each citation in a deck, in the order they were cited. */
export type DocumentCitations = string[][];
export type DocumentReferences = { style: CitationStyle | null; citations: DocumentCitations };

function parseCitations(value: string | undefined): DocumentCitations {
  try {
    const parsed: unknown = value ? JSON.parse(value) : [];
    return Array.isArray(parsed) ? parsed.filter((ids): ids is string[] => Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === "string")) : [];
  } catch { return []; }
}

/** The document's own citation style (null when it follows Settings) and the citations it records. */
export async function readDocumentReferences(bytes: ArrayBuffer | Uint8Array): Promise<DocumentReferences> {
  const xml = await (await JSZip.loadAsync(bytes)).file(PART)?.async("string");
  const style = valueOf(xml, NAME);
  return { style: isCitationStyle(style) ? style : null, citations: parseCitations(valueOf(xml, CITATIONS)) };
}

/** The document's own citation style, or null when it follows Settings. */
export async function readDocumentStyle(bytes: ArrayBuffer | Uint8Array): Promise<CitationStyle | null> {
  return (await readDocumentReferences(bytes)).style;
}

/** The package with each named custom property set to its value, or removed for null. Unchanged bytes when it already says so. */
async function withProperties(bytes: ArrayBuffer, values: Record<string, string | null>): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(bytes);
  const original = await zip.file(PART)?.async("string");
  const changes = Object.entries(values).filter(([name, value]) => (valueOf(original, name) ?? null) !== value);
  if (!changes.length) return bytes;
  let xml = original ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>`;
  for (const [name, value] of changes) {
    xml = xml.replace(propertyOf(name), "");
    if (value === null) continue;
    const pid = Math.max(1, ...[...xml.matchAll(/\bpid="(\d+)"/g)].map(match => Number(match[1]))) + 1;
    const entry = `<property fmtid="${FMTID}" pid="${pid}" name="${name}"><vt:lpwstr>${escapeXml(value)}</vt:lpwstr></property>`;
    xml = /<Properties\b[^>]*\/>/.test(xml)
      ? xml.replace(/<Properties\b([^>]*)\/>/, `<Properties$1>${entry}</Properties>`)
      : xml.replace(/<\/Properties>\s*$/, `${entry}</Properties>`);
  }
  zip.file(PART, xml);
  if (!original) {
    const types = await zip.file("[Content_Types].xml")?.async("string");
    if (types && !types.includes(`PartName="/${PART}"`)) zip.file("[Content_Types].xml", types.replace("</Types>", `<Override PartName="/${PART}" ContentType="${TYPE}"/></Types>`));
    const rels = await zip.file("_rels/.rels")?.async("string");
    if (rels && !rels.includes(REL)) {
      let id = 1;
      while (rels.includes(`Id="rId${id}"`)) id++;
      zip.file("_rels/.rels", rels.replace(/<\/Relationships>\s*$/, `<Relationship Id="rId${id}" Type="${REL}" Target="${PART}"/></Relationships>`));
    }
  }
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

/** The package with `style` as its own citation style, or with none for null. Unchanged bytes when it already says so. */
export function withDocumentStyle(bytes: ArrayBuffer, style: CitationStyle | null): Promise<ArrayBuffer> {
  return withProperties(bytes, { [NAME]: style });
}

/** The package with its own style and recorded citations. */
export function withDocumentReferences(bytes: ArrayBuffer, { style, citations }: DocumentReferences): Promise<ArrayBuffer> {
  return withProperties(bytes, { [NAME]: style, [CITATIONS]: citations.length ? JSON.stringify(citations) : null });
}

/** The open document's own style, for its menus and its saves. */
export type DocumentStyle = ReturnType<typeof documentStyle>;
export function documentStyle() {
  let value: CitationStyle | null = null;
  let citations: DocumentCitations = [];
  let loaded = false;
  let touched = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  return {
    get: () => value,
    /** The citations the document records, oldest first. */
    citations: () => citations,
    /** Whether saves must write the properties: the document has them, or the user changed them. */
    get needsWrite() { return touched || value !== null || citations.length > 0; },
    /** Takes what the opened bytes carry; a choice made meanwhile wins. */
    load(style: CitationStyle | null, recorded: DocumentCitations = []) {
      if (loaded || touched) return;
      loaded = true; value = style; citations = recorded; notify();
    },
    set(style: CitationStyle | null) { touched = true; value = style; notify(); },
    cite(ids: string[]) { if (!ids.length) return; touched = true; citations = [...citations, ids]; notify(); },
    references: (): DocumentReferences => ({ style: value, citations }),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
