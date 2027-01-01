import type { Node } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { Mapping } from "@tiptap/pm/transform";
import { clozeIdsOf, contextBlockIds, findClozeCard, isCardBlock, parseBlock, validatedClozeContext, type ClozeContext } from "./cards.ts";

type Block = { node: Node; pos: number };

// Choose the blocks a cloze card shows besides its own. A chosen block without
// an id gets one, which then stays with it through edits.
export function setClozeContext(tr: Transaction, cardId: string, positions: number[]) {
  const card = findClozeCard(tr.doc, cardId);
  if (!card) return false;
  const ids = positions.map((pos) => {
    const existing = tr.doc.nodeAt(pos)!.attrs.cardId;
    if (typeof existing === "string" && existing) return existing;
    const id = crypto.randomUUID();
    tr.setNodeAttribute(pos, "cardId", id);
    return id;
  });
  const context: ClozeContext = { ...validatedClozeContext(card.node.attrs.clozeContext) };
  const inNote = new Set<unknown>();
  tr.doc.descendants((node) => {
    if (node.isTextblock) inNote.add(node.attrs.cardId);
    return !node.isTextblock;
  });
  for (const local of card.localIds) {
    // A deleted block is not on offer; keep its link for when undo restores it.
    context[local] = [...ids, ...(context[local] ?? []).filter((id) => !inNote.has(id))];
  }
  tr.setNodeAttribute(card.pos, "clozeContext", validatedClozeContext(context));
  return true;
}

// Point every cloze that shows block `from` at block `to`.
export function renameContextBlock(tr: Transaction, from: string, to: string) {
  tr.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const context = validatedClozeContext(node.attrs.clozeContext);
    if (context && Object.values(context).some((ids) => ids.includes(from))) {
      tr.setNodeAttribute(pos, "clozeContext", validatedClozeContext(Object.fromEntries(
        Object.entries(context).map(([local, ids]) => [local, ids.map((id) => id === from ? to : id)]),
      )));
    }
    return false;
  });
}

// Where each piece of a block's content that is still there now starts, last first.
function* survivors(mapping: Mapping, node: Node, pos: number) {
  for (let at = pos + node.nodeSize - 1; at > pos + 1; at--) {
    const from = mapping.map(at - 1, 1);
    if (mapping.map(at, -1) > from) yield from;
  }
}

// The textblock around a position, which may be inside an inline formula.
function textblockAt(doc: Node, at: number): number | null {
  const $pos = doc.resolve(at);
  for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).isTextblock) return $pos.before(depth);
  return null;
}

// Joining a chosen block onto the one above, or pressing Enter at its start,
// parts its id from its text. Follow the text.
export function carryContextBlocks(tr: Transaction, oldDoc: Node, mapping: Mapping, oldBlocks: Block[]) {
  if (!oldBlocks.some(({ node }) => node.attrs.cardId)) return;
  const wanted = contextBlockIds(oldDoc);
  if (!wanted.size) return;
  for (const { node, pos } of oldBlocks) {
    const id = node.attrs.cardId;
    if (!wanted.has(id) || !node.content.size) continue;
    const empty: number[] = [];
    let present = false;
    tr.doc.descendants((block, at) => {
      if (block.attrs.cardId === id) {
        if (block.content.size) present = true;
        else empty.push(at);
      }
      return !block.isTextblock;
    });
    // Enter at the start copies or leaves the id on the empty line above.
    const release = () => { for (const at of empty) tr.setNodeAttribute(at, "cardId", null); };
    if (present) {
      release();
      continue;
    }
    // Follow text that is still there, from the end: it survives a join, a
    // split at the start and a change of block type, which may delete a typed
    // marker at the start. A deleted block has none, so its link just drops.
    const survivor = survivors(mapping, node, pos).next().value;
    if (survivor === undefined) continue;
    const at = textblockAt(tr.doc, tr.mapping.map(survivor));
    const block = at === null ? null : tr.doc.nodeAt(at)!;
    if (!block || !("cardId" in block.attrs)) continue;
    const destination = block.attrs.cardId;
    if (destination === id) continue;
    if (typeof destination === "string" && destination) renameContextBlock(tr, id, destination);
    else {
      release();
      tr.setNodeAttribute(at!, "cardId", id);
    }
  }
}

// A split or join can move a cloze to another block; its context goes along.
// A block split off starts with only what its own clozes bring, and a block a
// cloze leaves forgets it, so one typed there later starts without context.
export function carryClozeContext(tr: Transaction, mapping: Mapping, oldBlocks: Block[], cut?: ReadonlyMap<string, ReadonlySet<string>>) {
  // Map from inside the block: a move can put other blocks right before it.
  const image = (pos: number) => textblockAt(tr.doc, tr.mapping.map(mapping.map(pos + 1, -1), -1));
  const existing = new Set(oldBlocks.map(({ pos }) => image(pos)));
  const added = new Set<number>();
  const arrived = new Map<number, ClozeContext>();
  const departed = new Map<number, string[]>();
  const taken = new Map<number, Set<string>>();
  // The clozes each block already had, by the block's card id.
  const live = new Map<unknown, Set<string>>(oldBlocks.filter(({ node }) => node.attrs.cardId && isCardBlock(node) && !node.type.spec.code)
    .map(({ node }) => [node.attrs.cardId, new Set(clozeIdsOf(node).flatMap(({ id, from }) => from >= 0 ? [id] : []))]));
  for (const { node, pos } of oldBlocks) {
    const context = validatedClozeContext(node.attrs.clozeContext);
    if (!context || !isCardBlock(node) || node.type.spec.code) continue;
    const source = image(pos);
    // Only blocks holding this block's text were split off it; blocks moved or
    // put next to it keep their own context.
    for (const survivor of survivors(mapping, node, pos)) {
      const at = textblockAt(tr.doc, tr.mapping.map(survivor));
      if (at !== null && at !== source && !existing.has(at)) added.add(at);
    }
    const syntax = parseBlock(node);
    const survives = ({ from, to }: { from: number; to: number }) =>
      mapping.map(pos + 1 + to, -1) - mapping.map(pos + 1 + from, 1) === to - from;
    const intact = ({ from, to }: { from: number; to: number }) => {
      const cloze = syntax.clozes.find(({ inner }) => inner.from === from && inner.to === to);
      return !!cloze && survives(cloze.open) && survives(cloze.close);
    };
    for (const entry of clozeIdsOf(node, syntax)) {
      if (entry.from < 0 || cut?.get(node.attrs.cardId)?.has(entry.id)) continue;
      const mapped = mapping.mapResult(pos + 1 + entry.from, 1);
      if (mapped.deletedAcross) continue;
      const $pos = tr.doc.resolve(tr.mapping.map(mapped.pos, 1));
      if (!$pos.depth || !isCardBlock($pos.parent)) continue;
      const moved = clozeIdsOf($pos.parent).find(({ from }) => from === $pos.parentOffset);
      if (!moved) continue;
      const target = $pos.before();
      // Text left over from a deleted cloze brings no context to one that was
      // there before. A cloze that only moved, or was renumbered, keeps both braces.
      if (moved.id !== entry.id && live.get($pos.parent.attrs.cardId)?.has(moved.id) && !intact(entry)) continue;
      let ids = taken.get(target);
      if (!ids) taken.set(target, ids = new Set());
      ids.add(moved.id);
      if (context[entry.id]) arrived.set(target, { ...arrived.get(target), [moved.id]: context[entry.id] });
      if (source !== null && target !== source) departed.set(source, [...departed.get(source) ?? [], entry.id]);
    }
  }
  const write = (pos: number, context: ClozeContext) => {
    const next = validatedClozeContext(context);
    if (JSON.stringify(next) !== JSON.stringify(validatedClozeContext(tr.doc.nodeAt(pos)!.attrs.clozeContext))) {
      tr.setNodeAttribute(pos, "clozeContext", next);
    }
  };
  for (const pos of new Set([...added, ...taken.keys()])) {
    const kept = added.has(pos) ? {} : { ...validatedClozeContext(tr.doc.nodeAt(pos)!.attrs.clozeContext) };
    for (const id of taken.get(pos) ?? []) delete kept[id];
    write(pos, { ...kept, ...arrived.get(pos) });
  }
  for (const [pos, locals] of departed) {
    const block = tr.doc.nodeAt(pos);
    if (!block?.isTextblock) continue;
    const present = new Set(clozeIdsOf(block).flatMap(({ id, from }) => from >= 0 ? [id] : []));
    const rest = { ...validatedClozeContext(block.attrs.clozeContext) };
    for (const local of locals) if (!present.has(local)) delete rest[local];
    write(pos, rest);
  }
}
