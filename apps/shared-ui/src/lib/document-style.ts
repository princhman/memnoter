import JSZip from "jszip";
import { isCitationStyle, type CitationStyle } from "@/lib/references/index.ts";

// A Word document or deck can keep its own citation style, overriding the one
// in Settings. It is a custom document property (File > Info > Properties in
// Word and PowerPoint), which both keep through their own saves.

const NAME = "MemnoterCitationStyle";
const PART = "docProps/custom.xml";
const TYPE = "application/vnd.openxmlformats-officedocument.custom-properties+xml";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties";
const FMTID = "{D5CDD505-2E9C-101B-9397-08002B2CF9AE}";
const property = new RegExp(`<property\\b[^>]*\\bname="${NAME}"[^>]*>[\\s\\S]*?</property>`);

/** The document's own citation style, or null when it follows Settings. */
export async function readDocumentStyle(bytes: ArrayBuffer | Uint8Array): Promise<CitationStyle | null> {
  const xml = await (await JSZip.loadAsync(bytes)).file(PART)?.async("string");
  const value = xml?.match(property)?.[0].match(/<vt:lpwstr>([^<]*)<\/vt:lpwstr>/)?.[1];
  return isCitationStyle(value) ? value : null;
}

/** The package with `style` as its own citation style, or with none for null. Unchanged bytes when it already says so. */
export async function withDocumentStyle(bytes: ArrayBuffer, style: CitationStyle | null): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file(PART)?.async("string");
  const current = xml?.match(property)?.[0];
  const entry = style && `<property fmtid="${FMTID}" pid="PID" name="${NAME}"><vt:lpwstr>${style}</vt:lpwstr></property>`;
  if (!current && !entry) return bytes;
  if (current && entry && current.includes(`<vt:lpwstr>${style}</vt:lpwstr>`)) return bytes;
  if (xml) {
    const without = current ? xml.replace(current, "") : xml;
    const pid = Math.max(1, ...[...without.matchAll(/\bpid="(\d+)"/g)].map(match => Number(match[1]))) + 1;
    const next = !entry ? without : /<Properties\b[^>]*\/>/.test(without)
      ? without.replace(/<Properties\b([^>]*)\/>/, `<Properties$1>${entry.replace("PID", String(pid))}</Properties>`)
      : without.replace(/<\/Properties>\s*$/, `${entry.replace("PID", String(pid))}</Properties>`);
    zip.file(PART, next);
  } else {
    zip.file(PART, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${entry!.replace("PID", "2")}</Properties>`);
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

/** The open document's own style, for its menus and its saves. */
export type DocumentStyle = ReturnType<typeof documentStyle>;
export function documentStyle() {
  let value: CitationStyle | null = null;
  let loaded = false;
  let touched = false;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach(listener => listener());
  return {
    get: () => value,
    /** Whether saves must write the property: the document has one, or the user changed it. */
    get needsWrite() { return touched || value !== null; },
    /** Takes the style the opened bytes carry; a choice made meanwhile wins. */
    load(style: CitationStyle | null) { if (loaded || touched) return; loaded = true; value = style; notify(); },
    set(style: CitationStyle | null) { touched = true; value = style; notify(); },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
