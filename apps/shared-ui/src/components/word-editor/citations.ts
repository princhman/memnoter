import type { DocxEditorRef } from "@stll/folio-react";
import type { BlockContent, Paragraph, ParagraphContent } from "@stll/folio-core/types/document";
import { visitInlineContentSlots } from "@stll/folio-core/docx/paragraphTraversal";
import { formatBibliography, formatCitation, type CslItem, type ModuleReference } from "@/lib/reference-adapter";
import { citationInstruction, citationTags, wordTag } from "@/lib/word-bibliography";

// Word's own shapes: a citation is a CITATION field inside a content control
// marked w:citation; a bibliography is a BIBLIOGRAPHY field inside a
// w:bibliography control, inside the Bibliographies building-block gallery.

type Operation = Parameters<NonNullable<ReturnType<DocxEditorRef["getEditor"]>>["applyCanonicalOperations"]>[0][number];
const BIBLIOGRAPHY_GALLERY = '<w:docPartObj><w:docPartGallery w:val="Bibliographies"/><w:docPartUnique/></w:docPartObj>';
const sdtId = () => -Math.floor(1 + Math.random() * 2_000_000_000);
const preservedXml = (properties: unknown) => (properties as { preserved?: { children?: { xml: string }[] } }).preserved?.children?.map(entry => entry.xml).join("") ?? "";

function walkParagraphs(blocks: readonly BlockContent[], visit: (paragraph: Paragraph) => void) {
  for (const block of blocks) {
    if (block.type === "paragraph") visit(block);
    else if (block.type === "blockSdt" || block.type === "blockCustomXml") walkParagraphs(block.content, visit);
    else if (block.type === "table") for (const row of block.rows) for (const cell of row.cells) walkParagraphs(cell.content, visit);
  }
}
const documentOf = (instance: DocxEditorRef | null) => instance?.getDocument() ?? null;

/** Source tags every CITATION field of the main story names, in document order. */
export function citedTags(instance: DocxEditorRef | null) {
  const tags: string[] = [];
  const blocks = documentOf(instance)?.package.document.content ?? [];
  walkParagraphs(blocks, paragraph => visitInlineContentSlots(paragraph, ({ item }) => {
    if (item.type === "complexField" || item.type === "simpleField") for (const tag of citationTags(item.instruction)) if (!tags.includes(tag)) tags.push(tag);
    if (item.type === "preservedInline") for (const [, text] of item.xml.matchAll(/<w:instrText[^>]*>([^<]*)</g)) for (const tag of citationTags(text)) if (!tags.includes(tag)) tags.push(tag);
  }));
  return tags;
}

/** Inserts one citation for the picked references at the caret, as Word writes it. */
export function insertWordCitation(instance: DocxEditorRef | null, picked: ModuleReference[]) {
  const engine = instance?.getEditor();
  if (!instance || !engine || !picked.length) return false;
  const instruction = citationInstruction(picked.map(reference => wordTag(reference.citationKey)));
  const displayText = formatCitation(picked.map(reference => reference.csl));
  // Folio places a simple field at the caret; it is then given Word's own
  // citation control, which keeps Word's "Edit Citation" menu on it.
  if (!instance.insertField({ instruction, displayText })) return false;
  const paraId: unknown = engine.getState()?.selection.$from.parent.attrs.paraId;
  let target: Paragraph | undefined;
  walkParagraphs(documentOf(instance)?.package.document.content ?? [], paragraph => { if (paragraph.paraId === paraId) target = paragraph; });
  if (!target?.paraId || !target.content.some(item => item.type === "simpleField" && citationTags(item.instruction).length)) return true;
  const content: ParagraphContent[] = target.content.map(item => item.type !== "simpleField" || !citationTags(item.instruction).length ? item : {
    type: "inlineSdt", properties: { sdtType: "richText", id: sdtId(), preserved: { children: [{ index: 20, xml: "<w:citation/>" }] } },
    content: [{ type: "complexField", instruction: item.instruction, fieldType: "UNKNOWN",
      fieldCode: [{ type: "run", content: [{ type: "instrText", text: item.instruction }] }],
      fieldResult: item.content.length ? item.content.filter(child => child.type === "run") : [{ type: "run", content: [{ type: "text", text: displayText }] }] }],
  } as ParagraphContent);
  engine.applyCanonicalOperations([{ type: "replaceInline", story: "main", blockId: target.paraId, expected: target.content, content }]);
  instance.focus();
  return true;
}

function freshParaIds(instance: DocxEditorRef) {
  const used = new Set<string>();
  walkParagraphs(documentOf(instance)?.package.document.content ?? [], paragraph => { if (paragraph.paraId) used.add(paragraph.paraId.toUpperCase()); });
  let next = 0x4d450000;
  return () => { while (used.has(next.toString(16).toUpperCase().padStart(8, "0"))) next++; const id = next.toString(16).toUpperCase().padStart(8, "0"); used.add(id); return id; };
}

/** The cited works, resolved from the module's references first, then Word's own sources. */
export function citedWorks(instance: DocxEditorRef | null, references: ModuleReference[], wordSources: Map<string, CslItem>) {
  return citedTags(instance).map(tag => references.find(reference => wordTag(reference.citationKey) === tag)?.csl ?? wordSources.get(tag))
    .filter((item): item is CslItem => !!item);
}

/** The paragraphs of a BIBLIOGRAPHY field result: one per entry, the field spanning them. */
function bibliographyParagraphs(id: () => string, entries: string[]) {
  const formatting = { indentLeft: 720, indentFirstLine: -720, hangingIndent: true, spaceAfter: 240 };
  const lines = entries.length ? entries : ["There are no sources in the current document."];
  const paragraphs: Paragraph[] = lines.map((text, index) => ({
    type: "paragraph", paraId: id(), formatting, content: [
      ...(index === 0 ? [
        { type: "preservedInline", xml: '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>', text: "" },
        { type: "preservedInline", xml: '<w:r><w:instrText xml:space="preserve"> BIBLIOGRAPHY </w:instrText></w:r>', text: "" },
        { type: "run", content: [{ type: "preservedXml", xml: '<w:fldChar w:fldCharType="separate"/>', text: "" }] },
      ] : []),
      { type: "run", content: [{ type: "text", text }] },
    ] as ParagraphContent[],
  }));
  paragraphs.push({ type: "paragraph", paraId: id(), content: [{ type: "run", content: [{ type: "preservedXml", xml: '<w:fldChar w:fldCharType="end"/>', text: "" }] }] as ParagraphContent[] });
  return paragraphs;
}

/** The w:bibliography control of the first Bibliographies gallery, if the document has one. */
function findBibliography(blocks: readonly BlockContent[]): Extract<BlockContent, { type: "blockSdt" }> | undefined {
  for (const block of blocks) {
    if (block.type !== "blockSdt") continue;
    if (preservedXml(block.properties).includes("<w:bibliography/>")) return block;
    const inner = findBibliography(block.content);
    if (inner) return inner;
  }
}
export const hasWordBibliography = (instance: DocxEditorRef | null) => !!findBibliography(documentOf(instance)?.package.document.content ?? []);

/** Inserts a bibliography after the caret paragraph, or refreshes the existing one. */
export function insertWordBibliography(instance: DocxEditorRef | null, works: CslItem[]) {
  const engine = instance?.getEditor();
  const state = engine?.getState();
  if (!instance || !engine || !state) return false;
  const entries = formatBibliography(works);
  const existing = findBibliography(documentOf(instance)?.package.document.content ?? []);
  const id = freshParaIds(instance);
  const paragraphs = bibliographyParagraphs(id, entries);
  let operation: Operation;
  if (existing && existing.content.every(block => block.type === "paragraph")) {
    operation = { type: "replaceBlocks", story: "main", expected: existing.content as Paragraph[], blocks: paragraphs };
  } else {
    const paraId: unknown = state.selection.$from.parent.attrs.paraId;
    if (typeof paraId !== "string") return false;
    const block = {
      type: "blockSdt", properties: { sdtType: "buildingBlockGallery", id: sdtId(), preserved: { children: [{ index: 14, xml: BIBLIOGRAPHY_GALLERY }] } },
      content: [
        { type: "paragraph", paraId: id(), formatting: { spaceBefore: 240, spaceAfter: 240 },
          content: [{ type: "run", formatting: { bold: true, fontSize: 28 }, content: [{ type: "text", text: "References" }] }] },
        { type: "blockSdt", properties: { sdtType: "richText", id: sdtId(), preserved: { children: [{ index: 22, xml: "<w:bibliography/>" }] } }, content: paragraphs },
      ],
    } as unknown as BlockContent;
    operation = { type: "insertBlocks", story: "main", blocks: [block], at: { blockId: paraId, type: "after" } } as Operation;
  }
  const applied = engine.applyCanonicalOperations([operation]);
  instance.focus();
  return applied;
}
