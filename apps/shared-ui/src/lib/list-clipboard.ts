import type { Slice } from "@tiptap/pm/model";
import { getTextBetween, getTextSerializersFromSchema } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";

// An empty result lets ProseMirror try TipTap's usual clipboard serializer.
export function listClipboardText({ doc, selection, schema }: EditorState, slice: Slice): string {
  const { from, to, $from, $to } = selection;
  if (selection.ranges.length !== 1 || $from.sameParent($to) && $from.parent.inlineContent) return "";

  let hasList = false;
  doc.nodesBetween(from, to, node => {
    if (node.type.name === "listItem") hasList = true;
    return !hasList && !node.inlineContent;
  });
  if (!hasList || !slice.eq(selection.content())) return "";

  const textSerializers = getTextSerializersFromSchema(schema);
  const lines: string[] = [];
  doc.nodesBetween(from, to, (node, pos, parent, index) => {
    if (!node.isTextblock && !node.isLeaf && !textSerializers[node.type.name]) return;

    let prefix = "";
    if (parent?.type.name === "listItem") {
      const item = doc.resolve(pos);
      const list = item.node(-1);
      const marker = list.type.name === "orderedList" ? `${list.attrs.start + item.index(-1)}. ` : "- ";
      for (let depth = 1; depth < item.depth; depth++) {
        if (item.node(depth).type.name === "listItem") prefix += "  ";
      }
      prefix += index === 0 ? marker : " ".repeat(marker.length);
    }
    const start = pos + 1;
    const serialize = node.type.name in textSerializers ? textSerializers[node.type.name] : undefined;
    const text = serialize && parent
      ? serialize({ node, pos, parent, index, range: { from, to } })
      : getTextBetween(node, { from: Math.max(0, from - start), to: Math.min(node.content.size, to - start) }, { textSerializers });
    lines.push(prefix + text);
    return false;
  });
  return lines.join("\n");
}
