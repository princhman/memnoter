import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { type ProsemirrorBinding, updateYFragmentRange, yDocToProsemirrorJSON, ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import { TOC_ID_ATTRIBUTE } from "./outline";

export const SECTION_ORDER_ROOT = "sectionOrder";

type Boundary = { start: number; item: Y.ID };
type Run = { id: string | null; from: number; to: number; anchor?: Y.ID };
type SectionOrder = { physical: Run[]; visible: Run[]; chapters: Chapter[] };
type Chapter = { id: string; rowId: string; start: number; item: Y.ID };

function orderMap(root: Y.XmlFragment) {
  const doc = root.doc;
  if (!doc?.share.has(SECTION_ORDER_ROOT)) return;
  const shared = doc.share.get(SECTION_ORDER_ROOT);
  // An update declares the root name before Yjs knows its concrete type.
  if (shared?.constructor !== Y.AbstractType && !(shared instanceof Y.Map)) return;
  return doc.getMap<unknown>(SECTION_ORDER_ROOT);
}

export function legacySectionId(item: Y.ID) {
  return `chapter-${item.client}-${item.clock}`;
}

function liveChapters(blocks: ReturnType<Y.XmlFragment["toArray"]>, ids: ReadonlySet<string> = new Set(), legacyRows?: ReadonlySet<string>): Chapter[] {
  return blocks.flatMap((block, start) => {
    if (!(block instanceof Y.XmlElement) || block.nodeName !== "heading" ||
        Number(block.getAttribute("level")) !== 1 || !block._item) return [];
    const item = block._item.id;
    const attr = block.getAttribute(TOC_ID_ATTRIBUTE);
    const legacyId = legacySectionId(item);
    const rowId = typeof attr === "string" && attr ? attr : legacyId;
    // Keep a legacy heading in its slot when the editor gives it a TOC ID.
    // Closed notes can still have duplicate TOC IDs awaiting that repair.
    const useLegacyId = ids.has(legacyId) || (!ids.has(rowId) && legacyRows?.has(legacyId));
    return [{ id: useLegacyId ? legacyId : rowId, rowId, start, item }];
  });
}

function anchorItem(value: unknown): Y.ID | null {
  if (!value || typeof value !== "object" || !("item" in value)) return null;
  const item = value.item;
  if (!item || typeof item !== "object" || !("client" in item) || !("clock" in item) ||
      typeof item.client !== "number" || !Number.isSafeInteger(item.client) || item.client < 0 ||
      typeof item.clock !== "number" || !Number.isSafeInteger(item.clock) || item.clock < 0) return null;
  return Y.createID(item.client, item.clock);
}

function layout(root: Y.XmlFragment, blocks: ReturnType<Y.XmlFragment["toArray"]>, includeNew = false, legacyRows?: ReadonlySet<string>): SectionOrder | undefined {
  const map = orderMap(root);
  const rawIds = map?.get("ids");
  if (!Array.isArray(rawIds)) return;
  const ids = new Set(rawIds.filter((id): id is string => typeof id === "string" && id !== ""));
  const saved = map?.get("boundaries");
  const doc = root.doc;
  if (!doc) return;

  const chapters = liveChapters(blocks, ids, legacyRows);
  const boundaries = new Map<string, Boundary>();
  for (const chapter of chapters) {
    if ((includeNew || ids.has(chapter.id)) && !boundaries.has(chapter.id)) boundaries.set(chapter.id, chapter);
  }

  if (saved && typeof saved === "object") {
    for (const [id, value] of Object.entries(saved)) {
      if (boundaries.has(id) || !ids.has(id)) continue;
      const item = anchorItem(value);
      if (!item) continue;
      // Use the stored item even after a local undo has redone it. A reopened
      // replica cannot see Yjs's in-memory redone pointers.
      const resolved = Y.createAbsolutePositionFromRelativePosition(new Y.RelativePosition(null, null, item), doc, false);
      if (resolved?.type === root) boundaries.set(id, { start: resolved.index, item });
    }
  }

  // Several deleted headings can resolve to one index. Use their XML item
  // order to assign any following blocks to the last of those boundaries.
  let ranks: Map<string, number> | undefined;
  const key = (item: Y.ID) => `${item.client}:${item.clock}`;
  const rank = (item: Y.ID) => {
    if (!ranks) {
      ranks = new Map();
      for (let next = root._start; next; next = next.right) ranks.set(key(next.id), ranks.size);
    }
    return ranks.get(key(item)) ?? 0;
  };
  const sorted = [...boundaries].sort(([, a], [, b]) => a.start - b.start || rank(a.item) - rank(b.item));
  const intro: Run = { id: null, from: 0, to: sorted[0]?.[1].start ?? blocks.length };
  const runs = sorted.map(([id, entry], index): Run => ({
    id, from: entry.start, to: sorted[index + 1]?.[1].start ?? blocks.length, anchor: entry.item,
  }));
  const groups = new Map<string | null, Run[]>([[null, [intro]]]);
  let owner: string | null = null;
  for (const run of runs) {
    if (run.id !== null && ids.has(run.id)) {
      owner = run.id;
      groups.set(owner, [run]);
    } else {
      groups.get(owner)?.push(run);
    }
  }
  return {
    chapters,
    physical: [intro, ...runs],
    visible: [...groups.get(null) ?? [], ...[...ids].flatMap(id => groups.get(id) ?? [])],
  };
}

function orderBlocks<T>(blocks: T[], order: SectionOrder) {
  return order.visible.flatMap(run => blocks.slice(run.from, run.to));
}

export function orderedBlocks(root: Y.XmlFragment) {
  if (!orderMap(root)) return;
  const blocks = root.toArray();
  const order = layout(root, blocks);
  return order && orderBlocks(blocks, order);
}

export function sectionBlockAt(root: Y.XmlFragment, index: number) {
  const blocks = orderedBlocks(root);
  return blocks ? blocks[index] : root.get(index);
}

export function orderedNoteJSON(doc: Y.Doc): JSONContent {
  const json: JSONContent = yDocToProsemirrorJSON(doc, "default");
  const root = doc.getXmlFragment("default");
  if (!orderMap(root)) return json;
  const order = layout(root, root.toArray());
  return order && json.content ? { ...json, content: orderBlocks(json.content, order) } : json;
}

// An editor move can make a chapter that the saved order still lists where it
// used to be. Put it next to its neighbour, in the move's own Undo step.
export function placeChapter(root: Y.XmlFragment, row: string, neighbour: string, edge: "before" | "after", undo?: Y.UndoManager) {
  if (orderMap(root)) reorderSections(root, row, neighbour, edge, undo, undefined, true);
}

export function reorderSections(root: Y.XmlFragment, sourceRow: string, targetRow: string, edge: "before" | "after", undo?: Y.UndoManager, legacyRows?: ReadonlySet<string>, joinUndo?: boolean) {
  const blocks = root.toArray();
  const order = layout(root, blocks, true, legacyRows);
  const chapters = order?.chapters ?? liveChapters(blocks, undefined, legacyRows);
  const chapterId = (key: string) => chapters.find(chapter => chapter.rowId === key || legacySectionId(chapter.item) === key)?.id;
  const source = chapterId(sourceRow);
  const target = chapterId(targetRow);
  if (!source || !target || source === target) return false;
  const live = new Set(chapters.map(chapter => chapter.id));
  const ids = order?.visible.flatMap(run => run.id === null ? [] : [run.id]) ??
    [...live];
  const groups = new Map<string | null, string[]>([[null, []]]);
  let owner: string | null = null;
  for (const id of ids) {
    if (live.has(id)) {
      owner = id;
      groups.set(id, [id]);
    } else {
      groups.get(owner)?.push(id);
    }
  }
  const headings = [...groups.keys()].filter(id => id !== null && id !== source);
  headings.splice(headings.indexOf(target) + (edge === "after" ? 1 : 0), 0, source);
  const next = [null, ...headings].flatMap(id => groups.get(id) ?? []);
  if (next.every((id, index) => id === ids[index])) return false;

  const doc = root.doc;
  if (!doc) return false;
  const map = doc.getMap<unknown>(SECTION_ORDER_ROOT);
  undo?.addToScope(map);
  undo?.addTrackedOrigin(sectionReorderOrigin);
  if (!joinUndo) undo?.stopCapturing();
  const stored = map.get("boundaries");
  const boundaries = new Map<string, unknown>(stored && typeof stored === "object" ? Object.entries(stored) : []);
  for (const { id, item } of chapters) {
    if (!boundaries.has(id)) {
      boundaries.set(id, Y.relativePositionToJSON(new Y.RelativePosition(null, "default", item)));
    }
  }
  doc.transact(() => {
    map.set("boundaries", Object.fromEntries(boundaries));
    map.set("ids", next);
  }, sectionReorderOrigin);
  undo?.stopCapturing();
  return true;
}

const sectionReorderOrigin = Symbol("section reorder");

export function writeOrderedBlocks(binding: ProsemirrorBinding, after: Node, transactions: readonly Transaction[]) {
  const root = binding.type;
  if (!orderMap(root)) return false;
  const blocks = root.toArray();
  const order = layout(root, blocks);
  if (!order) return false;
  const first = transactions[0];
  if (!first || transactions.some(tr => tr.getMeta(ySyncPluginKey)?.isChangeOrigin)) return true;
  const before = first.before;
  const mapping = new Mapping();
  for (const tr of transactions) mapping.appendMapping(tr.mapping);

  // Walk the runs in display order to split the edited document, then diff
  // each range in XML order. A replacement may span disjoint XML ranges.
  const starts: number[] = [];
  before.forEach((_node, start) => starts.push(start));
  starts.push(before.content.size);
  let displayed = 0;
  const ranges = order.visible.filter(run => run.from < run.to || run.id === null).map(run => {
    const first = displayed;
    displayed += run.to - run.from;
    const boundary = starts[displayed];
    const mapped = mapping.mapResult(boundary, 1);
    let end = mapped.pos;
    if (mapped.deletedAcross && displayed < before.childCount) {
      // A paste ending inside the next title maps its old start into the
      // surviving heading. Keep that heading and its body in the same run.
      const heading = before.child(displayed);
      const $end = after.resolve(end);
      if (heading.type.name === "heading" && heading.attrs.level === 1 &&
          $end.depth === 1 && $end.parent.sameMarkup(heading) &&
          $end.before(1) >= mapping.map(boundary, -1)) {
        end = $end.before(1);
      }
    }
    return { run, first, end, nodes: new Array<Node>() };
  });
  // Earlier boundaries swallowed by the same replacement must end there too.
  for (let i = ranges.length - 2; i >= 0; i--) {
    ranges[i].end = Math.min(ranges[i].end, ranges[i + 1].end);
  }
  let index = 0;
  after.forEach((node, start) => {
    while (index + 1 < ranges.length && start >= ranges[index].end) index++;
    ranges[index].nodes.push(node);
  });
  const editedRuns = ranges.filter(({ run, first, nodes }) =>
    nodes.length !== run.to - run.from || nodes.some((node, index) => node !== before.child(first + index)));
  const nodesByRun = new Map(editedRuns.map(({ run, nodes }) => [run, nodes]));
  for (const run of [...order.physical].reverse()) {
    const nodes = nodesByRun.get(run);
    if (!nodes) continue;
    const item = run.anchor && Y.getItem(binding.doc.store, run.anchor);
    updateYFragmentRange(binding.doc, root, run.from, run.to, after.copy(Fragment.from(nodes)), binding,
      item instanceof Y.Item ? item : undefined);
  }
  return true;
}
