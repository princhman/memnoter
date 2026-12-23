import type { DocxEditorRef } from "@stll/folio-react";
import type { BlockContent, Paragraph, ParagraphContent } from "@stll/folio-core/types/document";
import { BUILT_IN_STYLE_NAME, createBuiltInStyleIndex } from "@stll/folio-core/docx/builtInStyles";
import { collectHeadings } from "@stll/folio-core/utils/headingCollector";
import { visitInlineContentSlots, visitParagraphRuns } from "@stll/folio-core/docx/paragraphTraversal";
import { preservedSdtChild } from "@stll/folio-core/docx/sdtProperties";
import { toast } from "sonner";

type Toc = { paragraphs: Paragraph[]; title: string };
function paragraphText(paragraph: Paragraph) {
  let text = "";
  visitParagraphRuns(paragraph, run => { for (const item of run.content) if (item.type === "text") text += item.text; });
  return text;
}
function isTocEntry(paragraph: Paragraph) {
  let found = false;
  visitInlineContentSlots(paragraph, ({ item }) => {
    if (item.type === "complexField" && /^(?:TOC\b|PAGEREF\s+_Toc)/i.test(item.instruction.trim())) found = true;
    if (item.type === "hyperlink" && item.anchor?.startsWith("_Toc")) found = true;
  });
  return found;
}
function findTablesOfContents(blocks: BlockContent[]): Toc[] {
  const found: Toc[] = [];
  for (let index = 0; index < blocks.length; index++) {
    const block = blocks[index];
    if (block.type === "blockSdt") {
      const gallery = preservedSdtChild(block.properties.preserved, "docPartObj");
      if (gallery && /Table of Contents/i.test(gallery) && block.content.every(child => child.type === "paragraph")) {
        const paragraphs = block.content.filter(child => child.type === "paragraph");
        if (paragraphs.length) found.push({ paragraphs, title: isTocEntry(paragraphs[0]) ? "Contents" : paragraphText(paragraphs[0]) || "Contents" });
      } else found.push(...findTablesOfContents(block.content));
    } else if (block.type === "blockCustomXml") found.push(...findTablesOfContents(block.content));
    else if (block.type === "table") for (const row of block.rows) for (const cell of row.cells) found.push(...findTablesOfContents(cell.content));
    else if (block.type === "paragraph" && isTocEntry(block)) {
      const previous = blocks[index - 1];
      const title = previous?.type === "paragraph" && (/^(?:contents|table of contents)$/i.test(paragraphText(previous).trim()) || /TOCHeading/i.test(previous.formatting?.styleId ?? "")) ? previous : undefined;
      const paragraphs = title ? [title, block] : [block];
      while (blocks[index + 1]?.type === "paragraph") {
        const next = blocks[index + 1];
        if (next.type !== "paragraph" || !isTocEntry(next)) break;
        paragraphs.push(next); index++;
      }
      found.push({ paragraphs, title: title ? paragraphText(title) : "Contents" });
    }
  }
  return found;
}

export function isTableOfContentsPosition(instance: DocxEditorRef | null, position: number) {
  const engine = instance?.getEditor();
  if (!engine || instance?.getEditorRef()?.getActiveView() !== engine.getView()) return false;
  const model = instance?.getDocument();
  const state = engine.getState();
  if (!model || !state) return false;
  const caretId: unknown = state.doc.resolve(position).parent.attrs.paraId;
  return findTablesOfContents(model.package.document.content).some(table =>
    table.paragraphs.some(paragraph => paragraph.paraId === caretId));
}

export function updateTableOfContents(instance: DocxEditorRef | null, position?: number) {
  const engine = instance?.getEditor();
  const model = instance?.getDocument();
  const state = engine?.getState();
  if (!engine || !model || !state) return false;
  const tables = findTablesOfContents(model.package.document.content);
  const caretId: unknown = (position === undefined ? state.selection.$from : state.doc.resolve(position)).parent.attrs.paraId;
  const toc = tables.find(table => table.paragraphs.some(paragraph => paragraph.paraId === caretId)) ?? tables[0];
  if (!toc) { toast.message("Insert a table of contents first"); return false; }
  const styles = createBuiltInStyleIndex(model.package.styles?.styles ?? [], model.package.styles?.docDefaults);
  const tocIds = new Set(toc.paragraphs.map(paragraph => paragraph.paraId));
  const headings = collectHeadings(state.doc, styles).filter(heading => !tocIds.has(heading.id));
  const paragraphs = new Map<string, Paragraph>();
  const bookmarkIds = new Set<number>();
  const bookmarkNames = new Set<string>();
  const usedIds = new Set<string>();
  const gather = (blocks: BlockContent[], main = true) => {
    for (const block of blocks) {
      if (block.type === "paragraph") {
        if (block.paraId) { usedIds.add(block.paraId.toUpperCase()); if (main) paragraphs.set(block.paraId, block); }
        visitInlineContentSlots(block, ({ item }) => {
          if (item.type === "bookmarkStart" || item.type === "bookmarkEnd") bookmarkIds.add(item.id);
          if (item.type === "bookmarkStart") bookmarkNames.add(item.name);
        });
      } else if (block.type === "blockSdt" || block.type === "blockCustomXml") gather(block.content, main);
      else if (block.type === "table") for (const row of block.rows) for (const cell of row.cells) gather(cell.content, main);
    }
  };
  gather(model.package.document.content);
  for (const part of [...model.package.headers?.values() ?? [], ...model.package.footers?.values() ?? []]) gather(part.content, false);
  for (const part of [...model.package.footnotes ?? [], ...model.package.endnotes ?? [], ...model.package.document.comments ?? []]) gather(part.content, false);
  let nextId = 1;
  const freshId = () => {
    while (usedIds.has(nextId.toString(16).toUpperCase().padStart(8, "0"))) nextId++;
    const id = nextId.toString(16).toUpperCase().padStart(8, "0"); usedIds.add(id); nextId++; return id;
  };
  const operations: Parameters<typeof engine.applyCanonicalOperations>[0][number][] = [];
  const titleStyle = styles.styleIdForBuiltInName(BUILT_IN_STYLE_NAME.tocHeading);
  const updated: Paragraph[] = [{ type: "paragraph", paraId: freshId(), ...(titleStyle ? { formatting: { styleId: titleStyle } } : {}), content: [{ type: "run", formatting: { bold: true }, content: [{ type: "text", text: toc.title }] }] }];
  const section = model.package.document.finalSectionProperties;
  const tabPosition = (section?.pageWidth ?? 12240) - (section?.marginLeft ?? 1440) - (section?.marginRight ?? 1440);
  let nextBookmarkId = 1;
  let nextBookmarkSuffix = 1;
  for (const heading of headings) {
    const paragraph = paragraphs.get(heading.id);
    if (!paragraph?.paraId) continue;
    let name: string | undefined;
    const ends = new Set<number>();
    visitInlineContentSlots(paragraph, ({ item }) => { if (item.type === "bookmarkEnd") ends.add(item.id); });
    visitInlineContentSlots(paragraph, ({ item }) => { if (item.type === "bookmarkStart" && item.name.startsWith("_Toc") && ends.has(item.id)) name ??= item.name; });
    if (!name) {
      while (bookmarkIds.has(nextBookmarkId)) nextBookmarkId++;
      while (bookmarkNames.has(`_TocMemnoter${nextBookmarkSuffix}`)) nextBookmarkSuffix++;
      const id = nextBookmarkId++;
      name = `_TocMemnoter${nextBookmarkSuffix++}`;
      operations.push({ type: "replaceInline", story: "main", blockId: paragraph.paraId, expected: paragraph.content, content: [{ type: "bookmarkStart", id, name }, ...paragraph.content, { type: "bookmarkEnd", id }] });
    }
    const page = engine.getPositionPage({ story: "main", blockId: paragraph.paraId, offset: 0 }) ?? 1;
    const logicalPage = engine.getLayout()?.pages.find(candidate => candidate.number === page)?.logicalNumber ?? page;
    const instruction = `PAGEREF ${name} \\h`;
    const content: ParagraphContent[] = [
      { type: "hyperlink", anchor: name, children: [{ type: "run", content: [{ type: "text", text: heading.text }] }] },
      { type: "run", content: [{ type: "tab" }] },
      { type: "complexField", instruction, fieldType: "PAGEREF", fieldCode: [{ type: "run", content: [{ type: "instrText", text: instruction }] }], fieldResult: [{ type: "run", content: [{ type: "text", text: String(logicalPage) }] }], dirty: true },
    ];
    const styleId = styles.styleIdForTableOfContentsLevel(heading.level + 1);
    updated.push({ type: "paragraph", paraId: freshId(), formatting: { ...(styleId ? { styleId } : {}), indentLeft: heading.level * 720, tabs: [{ position: tabPosition, alignment: "right", leader: "dot" }] }, content });
  }
  operations.push({ type: "replaceBlocks", story: "main", expected: toc.paragraphs, blocks: updated });
  const applied = engine.applyCanonicalOperations(operations);
  instance?.focus();
  return applied;
}
