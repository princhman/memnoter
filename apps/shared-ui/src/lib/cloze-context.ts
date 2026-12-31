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
    // The end of its text survives a join, a split at the start and a change
    // of block type, which may delete a typed marker at the start.
    const mapped = mapping.mapResult(pos + node.nodeSize - 1, -1);
    if (mapped.deletedAcross) continue;
    const $pos = tr.doc.resolve(tr.mapping.map(mapped.pos, -1));
    if (!$pos.depth || !$pos.parent.isTextblock || !("cardId" in $pos.parent.attrs)) continue;
    const destination = $pos.parent.attrs.cardId;
    if (destination === id) continue;
    if (typeof destination === "string" && destination) renameContextBlock(tr, id, destination);
    else {
      release();
      tr.setNodeAttribute($pos.before(), "cardId", id);
    }
  }
}

// A split or join can move a cloze to another block; its context goes along,
// and leaves the old block so a cloze typed there later starts without it.
export function carryClozeContext(tr: Transaction, mapping: Mapping, oldBlocks: Block[], cut?: ReadonlyMap<string, ReadonlySet<string>>) {
  for (const { node, pos } of oldBlocks) {
    const context = validatedClozeContext(node.attrs.clozeContext);
    if (!context || !isCardBlock(node) || node.type.spec.code) continue;
    const ids = clozeIdsOf(node, parseBlock(node));
    for (const [local, blocks] of Object.entries(context)) {
      if (cut?.get(node.attrs.cardId)?.has(local)) continue;
      const entry = ids.find(({ id }) => id === local);
      if (!entry || entry.from < 0) continue;
      const mapped = mapping.mapResult(pos + 1 + entry.from, 1);
      if (mapped.deletedAcross) continue;
      const $pos = tr.doc.resolve(tr.mapping.map(mapped.pos, 1));
      if (!$pos.depth || !isCardBlock($pos.parent)) continue;
      const moved = clozeIdsOf($pos.parent).find(({ from }) => from === $pos.parentOffset);
      if (!moved) continue;
      const target = $pos.before();
      const current = validatedClozeContext(tr.doc.nodeAt(target)!.attrs.clozeContext);
      if (!current?.[moved.id]) tr.setNodeAttribute(target, "clozeContext", { ...current, [moved.id]: blocks });
      const source = tr.mapping.map(mapping.map(pos, -1), -1);
      const left = source === target ? null : tr.doc.nodeAt(source);
      if (!left?.isTextblock || clozeIdsOf(left).some(({ id, from }) => id === local && from >= 0)) continue;
      const rest = { ...validatedClozeContext(left.attrs.clozeContext) };
      delete rest[local];
      tr.setNodeAttribute(source, "clozeContext", validatedClozeContext(rest));
    }
  }
}
