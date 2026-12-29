import { deleteMarkerText, stripGroupMarkers } from "./group-card-commands";
import type { EditorState } from "@tiptap/pm/state";
import { cardGroupsOf, clozeNotesOf, isCardBlock, isImageNode, parseBlock, type Range } from "./cards";

// Build one undoable edit for the block under the pointer, even when the
// context menu has retained a text selection elsewhere in that block.
export function convertCardToText(state: EditorState, pos: number) {
  const { doc, tr } = state;
  const hit = doc.resolve(pos);
  const group = cardGroupsOf(doc).find(g => g.valid && pos >= g.from && pos < g.to);
  if (group) stripGroupMarkers(tr, group);

  const note = clozeNotesOf(doc).find(n => pos >= n.from && pos < n.to);
  let range: Range | undefined = group && group.closer !== null ? { from: group.from, to: group.closer } : note;
  for (let depth = 1; depth <= hit.depth; depth++) {
    const node = hit.node(depth);
    if (node.type.name === "table" || (!range && isCardBlock(node))) {
      range = { from: hit.before(depth), to: hit.after(depth) };
      break;
    }
  }
  if (!range && hit.nodeAfter && isImageNode(hit.nodeAfter)) {
    range = { from: pos, to: pos + hit.nodeAfter.nodeSize };
  }
  if (!range) return null;

  doc.nodesBetween(range.from, range.to, (node, start) => {
    if (start < range.from) return;
    const at = tr.mapping.map(start);
    if (isImageNode(node) && node.attrs.masks?.length) tr.setNodeAttribute(at, "masks", []);
    if (note && node.attrs.clozeNote) tr.setNodeAttribute(at, "clozeNote", null);
    if (!isCardBlock(node)) return;
    if (node.attrs.cloze) tr.setNodeAttribute(at, "cloze", false);
    if (node.attrs.clozeGroups && parseBlock(node).clozes.length) tr.setNodeAttribute(at, "clozeGroups", null);
    // Removing clozes can expose a basic separator in the same paragraph.
    const base = at + 1;
    for (;;) {
      const block = tr.doc.nodeAt(at)!;
      const { clozes, separator, cards } = parseBlock(block);
      if (clozes.length) {
        for (const { open, close } of [...clozes].reverse()) {
          deleteMarkerText(tr, base + close.from, base + close.to);
          deleteMarkerText(tr, base + open.from, base + open.to);
        }
      } else if (separator && cards.length) {
        const { from, to } = separator;
        const spaces = block.textBetween(from, to).length === to - from &&
          block.textBetween(Math.max(0, from - 1), from) === " " &&
          block.textBetween(to, Math.min(to + 1, block.content.size)) === " ";
        deleteMarkerText(tr, base + from, base + to + Number(spaces));
      } else break;
    }
  });
  return tr.docChanged ? tr : null;
}
