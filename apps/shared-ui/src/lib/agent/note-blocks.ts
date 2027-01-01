// Stable block references over a note, and the edits an agent may make to it.
// A reference is the block's Yjs item id (which survives edits elsewhere) and a
// hash of its content, so a block that changed since it was read is refused.
import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node, type Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import * as Y from "yjs";
import { parseBlock } from "../cards.ts";
import { markdownToJSON } from "../markdown-paste.ts";
import { compatible } from "../markdown-paste-plugin.ts";
import { jsonToMarkdown } from "../markdown-export.ts";

export type Block = { ref: string; node: Node; pos: number; depth: number };

const LISTS = new Set(["bulletList", "orderedList", "taskList"]);

function hash(text: string) {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  return (value >>> 0).toString(36);
}

/** Top-level blocks, plus the items of lists so one can be edited alone. */
export function listBlocks(doc: Node, fragment: Y.XmlFragment): Block[] {
  const blocks: Block[] = [];
  const visit = (parent: Node, type: Y.XmlFragment | Y.XmlElement, start: number, depth: number) => {
    let pos = start;
    for (let index = 0; index < parent.childCount; index++) {
      const node = parent.child(index);
      const element = index < type.length ? type.get(index) : undefined;
      const id = element instanceof Y.XmlElement ? element._item?.id : undefined;
      if (element instanceof Y.XmlElement && id && element.nodeName === node.type.name) {
        blocks.push({ ref: `${id.client.toString(36)}-${id.clock.toString(36)}-${hash(JSON.stringify(node.toJSON()))}`, node, pos, depth });
        if (LISTS.has(node.type.name)) visit(node, element, pos + 1, depth + 1);
        else if (node.type.name === "listItem" || node.type.name === "taskItem") {
          // Only nested lists get their own entries; the text is the item's.
          let childPos = pos + 1;
          for (let child = 0; child < node.childCount; child++) {
            const list = node.child(child);
            const listElement = element.get(child);
            if (LISTS.has(list.type.name) && listElement instanceof Y.XmlElement) visit(list, listElement, childPos + 1, depth + 1);
            childPos += list.nodeSize;
          }
        }
      }
      pos += node.nodeSize;
    }
  };
  visit(doc, fragment, 0, 0);
  return blocks;
}

export function blockCards(node: Node) {
  let count = 0;
  const visit = (child: Node) => {
    if (child.isTextblock) count += parseBlock(child).cards.length;
    if (child.type.name === "image" && child.attrs.occlusion) count++;
  };
  visit(node);
  node.descendants(visit);
  return count;
}

// Content that Markdown cannot express; replacing it would lose it.
const RICH = new Set(["image", "inlineImage", "mention", "pdfTextQuote", "details", "table", "mermaidView"]);
export function richContent(node: Node) {
  const found = new Set<string>();
  const names: Record<string, string> = { image: "an image or drawing", inlineImage: "an image or audio", mention: "a link to another item", pdfTextQuote: "a PDF quote", details: "a foldable block", table: "a table", mermaidView: "a diagram" };
  const visit = (child: Node) => { if (RICH.has(child.type.name)) found.add(names[child.type.name]); };
  visit(node);
  node.descendants(visit);
  return [...found];
}

/** A list item's nested items are listed separately, unless the `whole` of it is wanted. */
export function blockMarkdown(node: Node, whole = false) {
  const json = node.toJSON() as JSONContent;
  const content = node.type.name === "listItem" || node.type.name === "taskItem"
    ? [{ type: node.type.name === "taskItem" ? "taskList" : "bulletList", content: [whole ? json : { ...json, content: json.content?.filter(child => !LISTS.has(child.type!)) }] }]
    : [json];
  return jsonToMarkdown({ type: "doc", content }, () => "image");
}

export function preview(node: Node) {
  const text = node.textContent.replace(/\s+/g, " ").trim();
  return text ? `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”` : `an empty ${node.type.name}`;
}

export function parseMarkdown(markdown: string, schema: Schema): Node[] {
  const [json] = compatible(markdownToJSON(markdown, undefined, { preserveMetadata: true }), schema);
  const doc = schema.nodeFromJSON(json);
  doc.check();
  const blocks: Node[] = [];
  doc.forEach(node => blocks.push(node));
  // A remote picture would be fetched when shown, which could carry note text away.
  doc.descendants(node => {
    if (node.type.name === "image" || node.type.name === "inlineImage") throw new Error("Images cannot be added. Write text only.");
  });
  return blocks;
}

export type NoteOperation =
  | { type: "insert"; markdown: string; ref?: string; where: "after" | "before" | "end" }
  | { type: "replace"; ref: string; markdown: string }
  | { type: "delete"; refs: string[] };

function find(blocks: Block[], ref: string) {
  const block = blocks.find(block => block.ref === ref);
  if (block) return block;
  const [client, clock] = ref.split("-");
  throw new Error(blocks.some(block => block.ref.startsWith(`${client}-${clock}-`))
    ? "That block changed since it was read. Read the note again."
    : "That block is no longer in the note. Read the note again.");
}

/** Adds the operation to `tr`. Throws without side effects when it is unsafe. */
export function planNoteEdit(tr: Transaction, fragment: Y.XmlFragment, operation: NoteOperation): string {
  const doc = tr.doc;
  const blocks = listBlocks(doc, fragment);
  const schema = doc.type.schema;
  if (operation.type === "delete") {
    if (!operation.refs.length) throw new Error("Name at least one block.");
    const targets = [...new Set(operation.refs)].map(ref => find(blocks, ref)).sort((a, b) => a.pos - b.pos);
    for (let index = targets.length - 1; index >= 0; index--) {
      const { pos, node } = targets[index];
      // Deleting inside another target is already covered by it.
      if (targets.some(other => other.pos < pos && other.pos + other.node.nodeSize >= pos + node.nodeSize)) continue;
      const $pos = tr.doc.resolve(pos);
      // A list loses itself with its last item; the note keeps one paragraph.
      if ($pos.parent.childCount === 1 && $pos.depth > 0) tr.delete($pos.before(), $pos.after());
      else if ($pos.depth === 0 && tr.doc.childCount === 1) tr.replaceWith(pos, pos + node.nodeSize, schema.nodes.paragraph.create());
      else tr.delete(pos, pos + node.nodeSize);
    }
    return `Deleted ${targets.length} block${targets.length === 1 ? "" : "s"}.`;
  }
  const parsed = parseMarkdown(operation.markdown, schema);
  if (!parsed.length) throw new Error("The Markdown is empty.");
  if (operation.type === "insert") {
    let pos = doc.content.size;
    let content = parsed;
    if (operation.ref) {
      const target = find(blocks, operation.ref);
      pos = operation.where === "before" ? target.pos : target.pos + target.node.nodeSize;
      // Items of the same kind of list join it instead of starting another.
      const list = content.length === 1 && LISTS.has(content[0].type.name) ? content[0] : undefined;
      const $pos = doc.resolve(pos);
      if (list && $pos.parent.type === list.type) content = list.content.content.slice();
    } else if (operation.where !== "end") throw new Error("Give the block to insert next to.");
    // An empty note's placeholder line gives way to the new content.
    const empty = !operation.ref && doc.childCount === 1 && doc.firstChild!.type.name === "paragraph" && !doc.firstChild!.content.size;
    const $pos = doc.resolve(pos);
    const fragmentToInsert = Fragment.from(content);
    if (!$pos.parent.canReplace($pos.index(), $pos.index(), fragmentToInsert)) throw new Error("That content cannot go there.");
    if (empty) tr.replaceWith(0, pos, fragmentToInsert);
    else tr.insert(pos, fragmentToInsert);
    return `Added ${content.length} block${content.length === 1 ? "" : "s"}.`;
  }
  const target = find(blocks, operation.ref);
  const rich = richContent(target.node);
  if (rich.length) throw new Error(`That block holds ${rich.join(" and ")}, which replacing would lose. Insert next to it instead.`);
  let { node, pos } = target;
  let [first] = parsed;
  let rest = parsed.slice(1);
  if (node.type.name === "listItem" || node.type.name === "taskItem") {
    // Edit the item's own line; its nested lists stay.
    if (parsed.length === 1 && LISTS.has(first.type.name) && first.childCount === 1) first = first.firstChild!.firstChild!;
    node = node.firstChild!;
    pos += 1;
  }
  if (node.isTextblock && first.isTextblock) {
    // Change only what differs, so card ids, clozes and marks around it stay.
    const next = first.content;
    let from = node.content.findDiffStart(next);
    if (from !== null) {
      let { a, b } = node.content.findDiffEnd(next)!;
      const overlap = from - Math.min(a, b);
      if (overlap > 0) { a += overlap; b += overlap; }
      tr.replace(pos + 1 + from, pos + 1 + a, first.slice(from, b));
    }
    // A plain line keeps being what it was: heading stays heading.
    if (first.type !== node.type && first.type.name !== "paragraph") {
      tr.setNodeMarkup(pos, first.type, { ...node.attrs, ...first.attrs, cardId: node.attrs.cardId, clozeIds: node.attrs.clozeIds, clozeContext: node.attrs.clozeContext });
    } else if (first.type.name === "heading" && first.attrs.level !== node.attrs.level) {
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, level: first.attrs.level });
    }
    if (rest.length) {
      const end = tr.mapping.map(pos + node.nodeSize, -1);
      const $end = tr.doc.resolve(end);
      if (!$end.parent.canReplace($end.index(), $end.index(), Fragment.from(rest))) throw new Error("That content cannot go there.");
      tr.insert(end, Fragment.from(rest));
    }
  } else {
    if (blockCards(node)) throw new Error("That block holds flashcards. Edit its lines one at a time, or delete it.");
    rest = parsed;
    const $pos = tr.doc.resolve(pos);
    if (!$pos.parent.canReplace($pos.index(), $pos.index() + 1, Fragment.from(rest))) throw new Error("That content cannot go there.");
    tr.replaceWith(pos, pos + node.nodeSize, Fragment.from(rest));
  }
  return "Replaced the block.";
}
