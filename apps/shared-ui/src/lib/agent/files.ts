import type JSZip from "jszip";
import { fromBase64, toBase64 } from "../base64.ts";
import { addDocumentBytes, publishDocument, readDocumentContent, saveDocumentContent, type DocumentRecord } from "../documents.ts";
import { queryClient } from "../query-client.ts";
import { documentsKey } from "../use-documents.ts";
import { flushOpenDocument } from "../word-document-session.ts";
import { assertWritable, writeOperation } from "../write-lifecycle.ts";

type Format = "docx" | "pptx" | "markdown";

export async function createFile(moduleId: string, kind: Format, name: string, markdown?: string) {
  if (!name.trim() || /[/\\]/.test(name)) throw new Error("Give a file name without a path.");
  if (kind !== "markdown" && markdown !== undefined) throw new Error("Only Markdown files take initial text.");
  const extension = kind === "markdown" ? "md" : kind;
  const filename = name.trim().replace(/\.(md|markdown|docx|pptx)$/i, "") + "." + extension;
  let bytes: Uint8Array;
  if (kind === "markdown") bytes = new TextEncoder().encode(markdown);
  else {
    const template = kind === "docx" ? await import("../../assets/blank.docx?url&inline") : await import("../../assets/blank.pptx?url");
    const response = await fetch(template.default);
    if (!response.ok) throw new Error("Could not load the file template.");
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  return writeOperation(async permit => {
    assertWritable(permit);
    const record = await addDocumentBytes({ moduleId, name: filename, bytes: Array.from(bytes) });
    await queryClient.invalidateQueries({ queryKey: documentsKey });
    return { documentId: record.id, contentId: record.contentId };
  });
}

function parse(xml: string) {
  if (/<!DOCTYPE/i.test(xml)) throw new Error("Document types are unsupported.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Invalid Office XML.");
  return doc;
}

async function xmlPart(zip: JSZip, path: string) {
  const entry = zip.file(path);
  if (!entry) throw new Error("Missing Office part: " + path);
  return entry.async("string");
}

// Slide filenames do not change when the user rearranges slides.
async function slideOrder(zip: JSZip) {
  const presentation = parse(await xmlPart(zip, "ppt/presentation.xml"));
  const rels = parse(await xmlPart(zip, "ppt/_rels/presentation.xml.rels"));
  const paths = new Map(Array.from(rels.getElementsByTagNameNS("*", "Relationship"), rel =>
    [rel.getAttribute("Id"), rel.getAttribute("Target")]));
  return Array.from(presentation.getElementsByTagNameNS("*", "sldId"), slide => {
    const id = slide.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    const target = id && paths.get(id);
    if (!target) throw new Error("Missing slide relationship.");
    return target.startsWith("/") ? target.slice(1) : "ppt/" + target;
  });
}

export async function fileSource(record: DocumentRecord, part?: string, expected?: string) {
  if (!record.moduleId || !["markdown", "docx", "pptx"].includes(record.kind)) throw new Error("Choose a Markdown, Word or presentation file in a module.");
  await flushOpenDocument(record.id);
  const { base64, contentId } = await readDocumentContent({ id: record.id });
  if (expected !== undefined && expected !== contentId) throw new Error("The file changed. Read it again before editing.");
  const bytes = fromBase64(base64);
  if (record.kind === "markdown") {
    if (part) throw new Error("Markdown files have no parts.");
    const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { contentId, source, encode: async (next: string) => new TextEncoder().encode(next) };
  }
  const { default: Zip } = await import("jszip");
  const zip = await Zip.loadAsync(bytes);
  const parts = record.kind === "pptx" ? await slideOrder(zip) : ["word/document.xml"];
  const extras = record.kind === "pptx" ? /^ppt\/notesSlides\/notesSlide\d+\.xml$/ : /^word\/(header\d+|footer\d+|footnotes|endnotes|styles)\.xml$/;
  parts.push(...Object.keys(zip.files).filter(path => extras.test(path)));
  const path = part ?? parts[0];
  if (!parts.includes(path) || !/^(word|ppt)\/[\w/.-]+\.xml$/.test(path) || path.includes("..")) throw new Error("Choose a listed editable part.");
  const source = await xmlPart(zip, path);
  return { contentId, parts, part: path, source, encode: async (next: string) => {
    const original = parse(source).documentElement;
    const root = parse(next).documentElement;
    if (original.localName !== root.localName || original.namespaceURI !== root.namespaceURI ||
      (path === "word/document.xml" && !root.getElementsByTagNameNS(root.namespaceURI, "body").length) ||
      (root.localName === "sld" && !root.getElementsByTagNameNS(root.namespaceURI, "spTree").length)) {
      throw new Error("Keep the Office part's root and document structure.");
    }
    zip.file(path, next);
    return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  }};
}

export async function arrangeSlides(record: DocumentRecord, expected: string, action: string, slide: number, to?: number) {
  if (!record.moduleId || record.kind !== "pptx") throw new Error("Choose a module presentation.");
  await flushOpenDocument(record.id);
  const { base64, contentId } = await readDocumentContent({ id: record.id });
  if (expected !== contentId) throw new Error("The presentation changed. Read it again.");
  const { createPptxEditor } = await import("@pptx-editor.dev/core/editor");
  const editor = createPptxEditor({ fixedMeasurer: true });
  try {
    const index = slide - 1;
    if (!(await editor.load(fromBase64(base64), { startSlide: index })).ok) throw new Error("Could not open the presentation.");
    const count = editor.snapshot().slides.length;
    if (index < 0 || index >= count || (action === "move" && (!to || to < 1 || to > count))) throw new Error("Choose a valid slide number.");
    const result = editor.exec(action === "move" ? { type: "moveSlides", indices: [index], to: to! - 1 }
      : action === "add" ? { type: "addSlide" } : action === "duplicate" ? { type: "duplicateSlide", index } : { type: "deleteSlide", index });
    const bytes = result.ok && editor.save();
    if (!bytes) throw new Error("The slide editor refused the change.");
    return bytes;
  } finally { editor.destroy(); }
}

export function saveFile(record: DocumentRecord, expectedContentId: string, bytes: Uint8Array) {
  return writeOperation(async permit => {
    const id = record.id;
    await flushOpenDocument(id);
    assertWritable(permit);
    const saved = await saveDocumentContent({ id, expectedContentId, bytesBase64: toBase64(bytes) });
    try {
      await publishDocument({ id, expectedContentId: saved.contentId });
    } catch {
      throw new Error("Saved locally, but publishing failed. Read the file before making further changes.");
    } finally {
      await queryClient.invalidateQueries({ queryKey: documentsKey });
    }
    return { documentId: id, contentId: saved.contentId };
  });
}

export { slideOrder };
