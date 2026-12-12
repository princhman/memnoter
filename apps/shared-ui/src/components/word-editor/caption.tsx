import { CanonicalSessionError } from "@stll/folio-core/canonical/canonicalSession";
import type { DocxEditorRef } from "@stll/folio-react";
import type { BlockContent, Paragraph, StyleDefinitions } from "@stll/folio-core/types/document";
import { BUILT_IN_STYLE_NAME, createBuiltInStyleIndex } from "@stll/folio-core/docx/builtInStyles";
import { BLOCK_TREE_DESCENT, visitBlockTreeRecords, visitDocxParagraphs, withInlineContentRewritten } from "@stll/folio-core/docx/paragraphTraversal";
import { getTableContext } from "@stll/folio-core/prosemirror";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Node } from "@tiptap/pm/model";
import { paintedStartSelector } from "@stll/folio-core/utils/paintedPositions";
import { parseFieldInstruction } from "@stll/folio-core/docx/fieldParser";
import { isWriteAdmitted } from "@/lib/write-lifecycle";
import { wordCaptionFields, type CaptionLabel } from "@/lib/word-caption-fields";
import { toast } from "sonner";
import "../saved-image.css";
import "./caption.css";

type Engine = NonNullable<ReturnType<DocxEditorRef["getEditor"]>>;
type ObjectTarget = { blockId: string; label: CaptionLabel; node: Node; imageOffset?: number };
type Caption = { paragraph: Paragraph; label: CaptionLabel; number: string; text: string; fieldIndex: number };
type Target = { engine: Engine; object?: ObjectTarget; caption?: Caption; anchor?: HTMLElement; label: CaptionLabel; number: string };

function plainText(content: Paragraph["content"]) {
  let text = "";
  for (const item of content) {
    if (item.type !== "run") return null;
    for (const child of item.content) {
      if (child.type !== "text") return null;
      text += child.text;
    }
  }
  return text;
}

function captionField(paragraph: Paragraph | undefined, styleId: string | undefined) {
  if (!paragraph?.paraId || !styleId || paragraph.formatting?.styleId !== styleId) return;
  const fieldIndex = paragraph.content.findIndex(item => item.type === "simpleField" || item.type === "complexField");
  const field = paragraph.content[fieldIndex];
  if (field?.type !== "simpleField" && field?.type !== "complexField") return;
  const instruction = parseFieldInstruction(field.instruction);
  if (instruction.type !== "SEQ") return;
  const name = instruction.argument?.toLowerCase();
  const label = name === "figure" ? "Figure" : name === "table" ? "Table" : null;
  if (label) return { paragraph, label, field, fieldIndex } as const;
}

function readCaption(match: ReturnType<typeof captionField>): Caption | undefined {
  if (!match) return;
  const { paragraph, field, fieldIndex, label } = match;
  if (plainText(paragraph.content.slice(0, fieldIndex))?.trim() !== label) return;
  const number = plainText(field.type === "simpleField" ? field.content : field.fieldResult);
  const tail = plainText(paragraph.content.slice(fieldIndex + 1));
  if (!number || tail === null || (tail && !tail.startsWith(":"))) return;
  return { paragraph, label, number, text: tail.slice(1).trim(), fieldIndex };
}

function captionDocument(instance: DocxEditorRef) {
  if (instance.getEditorRef()?.getActiveView()?.composing) return null;
  try { return instance.getDocument(); }
  catch (error) {
    if (error instanceof CanonicalSessionError && error.ground.condition === "composing") return null;
    throw error;
  }
}

function captionStyle(instance: DocxEditorRef) {
  const styles = captionDocument(instance)?.package.styles;
  return createBuiltInStyleIndex(styles?.styles ?? [], styles?.docDefaults).styleIdForBuiltInName(BUILT_IN_STYLE_NAME.caption);
}

function firstTableParagraph(table: Node) {
  let blockId: string | undefined;
  table.descendants(node => {
    if (node.type.name === "table") return false;
    if (!blockId && typeof node.attrs.paraId === "string") blockId = node.attrs.paraId;
    return !blockId;
  });
  return blockId;
}

function selectedObject(engine: Engine, tablePos?: number): ObjectTarget | undefined {
  const state = engine.getState();
  if (!state) return;
  const { $from } = state.selection;
  if (tablePos === undefined && $from.nodeAfter?.type.name === "image" && typeof $from.parent.attrs.paraId === "string") {
    return { blockId: $from.parent.attrs.paraId, label: "Figure", node: $from.parent, imageOffset: $from.parentOffset };
  }
  const pos = tablePos ?? getTableContext(state).tablePos;
  const table = pos === undefined ? null : state.doc.nodeAt(pos);
  const blockId = table?.type.name === "table" ? firstTableParagraph(table) : undefined;
  if (table && blockId) return { blockId, label: "Table", node: table };
}

function objectPosition(engine: Engine, object: ObjectTarget) {
  let position: number | undefined;
  engine.getState()?.doc.descendants((node, pos) => {
    if (position !== undefined) return false;
    if (object.label === "Figure" && node.attrs.paraId === object.blockId && node.eq(object.node)) {
      position = pos + 1 + (object.imageOffset ?? 0);
    } else if (object.label === "Table" && node.type.name === "table" && firstTableParagraph(node) === object.blockId && node.eq(object.node)) {
      position = pos;
    }
    return position === undefined;
  });
  return position;
}

type BlockSlot = { blocks: BlockContent[]; index: number };
function anchorSlot(blocks: BlockContent[], object: ObjectTarget, table?: BlockSlot): BlockSlot | undefined {
  for (const [index, block] of blocks.entries()) {
    if (block.type === "paragraph" && block.paraId === object.blockId) {
      return object.label === "Table" ? table : { blocks, index };
    }
    if (block.type === "table") {
      for (const row of block.rows) for (const cell of row.cells) {
        const match = anchorSlot(cell.content, object, { blocks, index });
        if (match) return match;
      }
    } else if (block.type === "blockSdt" || block.type === "blockCustomXml") {
      const match = anchorSlot(block.content, object, table);
      if (match) return match;
    }
  }
}

function adjacentCaption(slot: BlockSlot, label: CaptionLabel, styleId: string | undefined) {
  const direction = label === "Figure" ? 1 : -1;
  for (const offset of [direction, -direction]) {
    const block = slot.blocks[slot.index + offset];
    if (block?.type !== "paragraph") continue;
    const caption = captionField(block, styleId);
    if (caption?.label !== label) continue;
    // The old dialog allowed either side. Prefer the conventional owner if
    // another object sits on the other side of a legacy caption.
    const other = slot.blocks[slot.index + 2 * offset];
    if (offset !== direction && (label === "Table" ? other?.type === "table" :
      other?.type === "paragraph" && other.content.some(item => item.type === "run" && item.content.some(child => child.type === "drawing")))) continue;
    return caption;
  }
}

function insertionNumber(blocks: BlockContent[], anchor: BlockContent, label: CaptionLabel) {
  const instructions: string[] = [];
  const collect = (content: Paragraph["content"]) => {
    for (const item of content) {
      if (item.type === "deletion" || item.type === "moveFrom") continue;
      if ((item.type === "complexField" || item.type === "simpleField") && wordCaptionFields.owns(item.instruction)) instructions.push(item.instruction);
      withInlineContentRewritten(item, children => { collect(children); return children; });
    }
  };
  let reached = false;
  visitBlockTreeRecords(blocks, record => {
    if (record === anchor && label === "Table") reached = true;
    if (!reached && record.type === "paragraph") collect(record.content);
    if (record === anchor) reached = true;
    return reached || record.type === "paragraph" ? BLOCK_TREE_DESCENT.prune : BLOCK_TREE_DESCENT.descend;
  });
  instructions.push(`SEQ ${label}`);
  const texts = wordCaptionFields.displayTexts(instructions);
  return texts[texts.length - 1] ?? "1";
}

export function captionAction(instance: DocxEditorRef | null, tablePos?: number) {
  const engine = instance?.getEditor();
  const view = engine?.getView();
  if (!instance || !engine || !view?.editable || view !== instance.getEditorRef()?.getActiveView()) return;
  const object = selectedObject(engine, tablePos);
  if (!object) return;
  const blocks = captionDocument(instance)?.package.document.content;
  const slot = blocks && anchorSlot(blocks, object);
  if (!blocks || !slot) return;
  const current = adjacentCaption(slot, object.label, captionStyle(instance));
  const caption = readCaption(current);
  if (current && !caption) return;
  return { engine, object, slot, blocks, caption };
}

export function captionCommandLabel(instance: DocxEditorRef | null, tablePos?: number) {
  const action = captionAction(instance, tablePos);
  if (action) return action.caption ? "Edit caption" : "Add caption";
}

export function captionTarget(instance: DocxEditorRef | null, tablePos?: number): Target | null {
  const action = captionAction(instance, tablePos);
  if (!action || !isWriteAdmitted()) return null;
  const { engine, object, slot, blocks, caption } = action;
  return { engine, object, caption, label: object.label, number: caption?.number ?? insertionNumber(blocks, slot.blocks[slot.index], object.label) };
}

function insertCaption(instance: DocxEditorRef | null, target: Target, text: string) {
  const { engine, object, label } = target;
  if (!object) return false;
  const model = instance?.getEditor() === engine ? captionDocument(instance) : null;
  if (!model) return false;
  const pkg = model.package;
  const ids = new Set<string>();
  visitDocxParagraphs({ ...pkg, documentBody: pkg.document }, paragraph => {
    if (paragraph.paraId) ids.add(paragraph.paraId.toUpperCase());
  });
  for (const comment of pkg.document.comments ?? []) {
    visitDocxParagraphs({ documentBody: { ...pkg.document, content: comment.content } }, paragraph => {
      if (paragraph.paraId) ids.add(paragraph.paraId.toUpperCase());
    });
  }
  let number = 1;
  const hex = () => number.toString(16).toUpperCase().padStart(8, "0");
  while (ids.has(hex())) number++;
  const paraId = hex();
  const styles = createBuiltInStyleIndex(pkg.styles?.styles ?? [], pkg.styles?.docDefaults);
  const existing = styles.styleIdForBuiltInName(BUILT_IN_STYLE_NAME.caption);
  let styleId = existing ?? "Caption";
  while (!existing && pkg.styles?.styles.some(style => style.styleId.toLowerCase() === styleId.toLowerCase())) styleId += "_";
  const instruction = `SEQ ${label}`;
  const caption: Paragraph = {
    type: "paragraph", paraId, formatting: { styleId }, content: [
      { type: "run", content: [{ type: "text", text: `${label} ` }] },
      { type: "complexField", instruction, fieldType: "SEQ",
        fieldCode: [{ type: "run", content: [{ type: "instrText", text: instruction }] }],
        fieldResult: [{ type: "run", content: [{ type: "text", text: target.number }] }] },
      ...(text ? [{ type: "run" as const, content: [{ type: "text" as const, text: `: ${text}` }] }] : []),
    ],
  };
  const operations: Parameters<typeof engine.applyCanonicalOperations>[0][number][] = [];
  if (!existing) {
    const part = <Key extends "styles" | "numbering" | "relationships" | "media">(key: Key) => {
      const value = pkg[key];
      return value !== undefined ? { type: "present" as const, value } :
        { type: Object.prototype.hasOwnProperty.call(pkg, key) ? "undefined" as const : "omitted" as const };
    };
    const next: StyleDefinitions = { ...pkg.styles, styles: [...pkg.styles?.styles ?? [], {
      type: "paragraph", styleId, name: "Caption", basedOn: styles.styleIdForBuiltInName(BUILT_IN_STYLE_NAME.normal),
      pPr: { spaceBefore: 120, spaceAfter: 120 }, rPr: { italic: true, fontSize: 18 },
    }] };
    const relationships = part("relationships").type;
    const media = part("media").type;
    operations.unshift({ type: "setPackageResources", expected: { styles: part("styles"), numbering: part("numbering") },
      resources: { styles: { type: "present", value: next }, numbering: part("numbering") },
      relationships: { expected: relationships, next: relationships, entries: [] },
      media: { expected: media, next: media, entries: [] } });
  }
  operations.push({ type: "insertBlocks", story: "main", blocks: [caption], at: {
    blockId: object.blockId, type: label === "Table" ? "beforeTable" : "after",
  } });
  return engine.applyCanonicalOperations(operations);
}


const paintedCaption = ".layout-paragraph[data-para-id]";

export function useWordCaptions(editor: { current: DocxEditorRef | null }, ready: boolean, readonly: boolean, open: (target: Target) => void) {
  const onOpen = useRef(open);
  onOpen.current = open;
  useLayoutEffect(() => {
    const instance = editor.current;
    const scroll = instance?.getScrollRoot();
    if (!instance || !scroll || !ready) return;
    const marked = new Set<HTMLElement>();
    let frame = 0;
    const sync = () => {
      frame = 0;
      const blocks = captionDocument(instance)?.package.document.content;
      if (!blocks) return;
      for (const element of marked) element.classList.remove("word-caption-display", "word-caption-clickable");
      marked.clear();
      const styleId = captionStyle(instance);
      if (!styleId) return;
      const ids = new Set<string>();
      visitBlockTreeRecords(blocks, record => {
        if (record.type !== "paragraph") return BLOCK_TREE_DESCENT.descend;
        if (record.paraId && readCaption(captionField(record, styleId))) ids.add(record.paraId);
        return BLOCK_TREE_DESCENT.prune;
      });
      for (const element of scroll.querySelectorAll<HTMLElement>(`.layout-page-content ${paintedCaption}`)) {
        if (!ids.has(element.dataset.paraId ?? "")) continue;
        element.classList.add("word-caption-display");
        element.classList.toggle("word-caption-clickable", !readonly);
        marked.add(element);
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    const click = (event: MouseEvent) => {
      const anchor = event.target instanceof Element ? event.target.closest<HTMLElement>(".word-caption-clickable") : null;
      const engine = instance.getEditor();
      if (!anchor || readonly || !engine?.getView()?.editable || !isWriteAdmitted()) return;
      const caption = findCaption(instance, anchor.dataset.paraId);
      if (!caption) return;
      event.preventDefault();
      event.stopPropagation();
      onOpen.current({ engine, caption, anchor, label: caption.label, number: caption.number });
    };
    sync();
    scroll.addEventListener("click", click, true);
    const stop = instance.onLayoutChange(schedule);
    return () => {
      cancelAnimationFrame(frame);
      stop();
      scroll.removeEventListener("click", click, true);
      for (const element of marked) element.classList.remove("word-caption-display", "word-caption-clickable");
    };
  }, [editor, ready, readonly]);
}

function findCaption(instance: DocxEditorRef, id: string | undefined) {
  const blocks = captionDocument(instance)?.package.document.content;
  if (!id || !blocks) return;
  const styleId = captionStyle(instance);
  let caption: Caption | undefined;
  visitBlockTreeRecords(blocks, record => {
    if (record.type !== "paragraph") return BLOCK_TREE_DESCENT.descend;
    if (record.paraId === id) caption = readCaption(captionField(record, styleId));
    return BLOCK_TREE_DESCENT.prune;
  });
  return caption;
}

function saveCaption(instance: DocxEditorRef | null, target: Target, text: string) {
  const { engine, object, caption } = target;
  if (!instance || instance.getEditor() !== engine || !engine.getView()?.editable || !isWriteAdmitted()) return false;
  if (object && objectPosition(engine, object) === undefined) return false;
  if (caption) {
    const current = findCaption(instance, caption.paragraph.paraId);
    if (!current || JSON.stringify(current.paragraph) !== JSON.stringify(caption.paragraph)) return false;
    const { paragraph, fieldIndex } = current;
    if (!text) return engine.applyCanonicalOperations([{ type: "replaceBlocks", story: "main", expected: [paragraph], blocks: [] }]);
    const content = paragraph.content.slice(0, fieldIndex + 1);
    const previous = paragraph.content[fieldIndex + 1];
    content.push({ type: "run", ...(previous?.type === "run" && { formatting: previous.formatting }), content: [{ type: "text", text: `: ${text}` }] });
    return engine.applyCanonicalOperations([{ type: "replaceInline", story: "main", blockId: paragraph.paraId!,
      expected: paragraph.content, content }]);
  }
  const blocks = captionDocument(instance)?.package.document.content;
  const slot = object && blocks && anchorSlot(blocks, object);
  if (!slot || adjacentCaption(slot, target.label, captionStyle(instance))) return false;
  return insertCaption(instance, target, text);
}

export function InlineCaption({ instance, target, close }: { instance: DocxEditorRef | null; target: Target; close: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const layer = useRef<HTMLSpanElement>(null);
  const finished = useRef(false);
  const finish = (save: boolean, focusEditor = false) => {
    if (finished.current) return;
    finished.current = true;
    const text = field.current?.value.trim() ?? "";
    if (save && (target.caption ? !text || text !== target.caption.text : text) && !saveCaption(instance, target, text)) {
      toast.error("Couldn’t save the caption here.");
    }
    close();
    if (focusEditor) instance?.focus();
  };
  useLayoutEffect(() => {
    const scroll = instance?.getScrollRoot();
    const input = field.current;
    const overlay = layer.current;
    if (!instance || !scroll || !input || !overlay) return;
    let painted: HTMLElement | null = null;
    let frame = 0;
    let first = true;
    const update = () => {
      frame = 0;
      const id = target.caption?.paragraph.paraId;
      const object = target.object;
      const pos = object && objectPosition(target.engine, object);
      const selector = id ? `${paintedCaption}[data-para-id="${CSS.escape(id)}"]` : pos === undefined ? null :
        `${object?.label === "Table" ? ".layout-table" : ":is(.layout-run-image, .layout-block-image, .layout-page-floating-image, .layout-cell-floating-image, .layout-run:has(> .layout-run-image))"}${paintedStartSelector(pos)}`;
      const anchor = target.anchor?.isConnected ? target.anchor : selector ?
        scroll.querySelector<HTMLElement>(`.layout-page ${selector}`) ??
          (!id && object?.label === "Figure"
            ? scroll.querySelector<HTMLElement>(`${paintedCaption}[data-para-id="${CSS.escape(object.blockId)}"]`)
            : null)
        : null;
      if (anchor !== painted) {
        painted?.classList.remove("word-caption-under-edit");
        painted = anchor || null;
        if (id) painted?.classList.add("word-caption-under-edit");
      }
      if (!anchor) {
        overlay.style.clipPath = "inset(100%)";
        return;
      }
      const bounds = anchor.getBoundingClientRect();
      const clip = scroll.getBoundingClientRect();
      const page = anchor.closest<HTMLElement>(".layout-page");
      const zoom = page?.offsetWidth ? page.getBoundingClientRect().width / page.offsetWidth : 1;
      const width = Math.min(Math.max(bounds.width, 128 * zoom), clip.width);
      const left = Math.max(clip.left, Math.min(bounds.left, clip.right - width));
      overlay.style.width = `${width / zoom}px`;
      overlay.style.transform = `scale(${zoom})`;
      const height = overlay.getBoundingClientRect().height;
      const top = id ? bounds.top : target.label === "Table" ? bounds.top - height - 4 * zoom : bounds.bottom + 4 * zoom;
      overlay.style.left = `${left}px`;
      overlay.style.top = `${top}px`;
      overlay.style.clipPath = `inset(${Math.max(0, clip.top - top) / zoom}px 0 ${Math.max(0, top + height - clip.bottom) / zoom}px 0)`;
      if (first) {
        first = false;
        if (top < clip.top + 4 || top + height > clip.bottom - 4) {
          scroll.scrollTop += top < clip.top + 4 ? top - clip.top - 4 : top + height - clip.bottom + 4;
          schedule();
        }
      }
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    scroll.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    const stop = instance.onLayoutChange(schedule);
    return () => {
      cancelAnimationFrame(frame);
      painted?.classList.remove("word-caption-under-edit");
      stop();
      observer.disconnect();
      scroll.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [instance, target]);
  return createPortal(
    <span ref={layer} className="note-image-caption word-caption-editor">
      <span className="note-image-caption-edit">
        <span>{target.label} {target.number}:</span>
        <input ref={field} aria-label={`${target.label} caption`} defaultValue={target.caption?.text} placeholder="Caption"
          onBlur={() => finish(true)} onKeyDown={event => {
            event.stopPropagation();
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Enter" || event.key === "Escape") {
              event.preventDefault();
              finish(event.key === "Enter", true);
            }
          }} />
      </span>
    </span>, document.body);
}
