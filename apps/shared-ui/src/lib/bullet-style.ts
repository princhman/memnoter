import { Extension, type Editor } from "@tiptap/core";

export const BULLET_STYLES = ["mixed", "solid", "hollow", "square", "dash"] as const;
export type BulletStyle = (typeof BULLET_STYLES)[number];

// Unset follows the parent list, and by default cycles with depth (App.css).
export const BulletStyles = Extension.create({
  name: "bulletStyles",
  addGlobalAttributes: () => [{
    types: ["bulletList"],
    attributes: { bulletStyle: {
      default: null,
      parseHTML: element => BULLET_STYLES.find(style => style === element.getAttribute("data-bullet-style")) ?? null,
      renderHTML: attrs => attrs.bulletStyle ? { "data-bullet-style": attrs.bulletStyle } : {},
    } },
  }],
});

// The closest bulleted list around the whole selection.
function selectedList(editor: Editor) {
  const { $from, to } = editor.state.selection;
  for (let depth = $from.sharedDepth(to); depth > 0; depth--) {
    const name = $from.node(depth).type.name;
    if (name === "orderedList") return null;
    if (name === "bulletList") return { depth, node: $from.node(depth), pos: $from.before(depth) };
  }
  return null;
}

function inheritedStyle(editor: Editor, depth: number): BulletStyle | null {
  for (let parent = depth - 1; parent > 0; parent--) {
    const style = editor.state.selection.$from.node(parent).attrs.bulletStyle;
    if (style) return style;
  }
  return null;
}

/** The style the selection's list shows, or "" without a single bulleted list. */
export function bulletStyle(editor: Editor): BulletStyle | "" {
  const list = selectedList(editor);
  return list ? list.node.attrs.bulletStyle ?? inheritedStyle(editor, list.depth) ?? "mixed" : "";
}

/** A selection outside lists can become one; a selection across lists has no one list to style. */
export function canSetBulletStyle(editor: Editor) {
  return !!selectedList(editor) || !editor.isActive("bulletList") && editor.can().toggleBulletList();
}

/** Style one list, including its nested levels. Other lists keep theirs. */
export function setBulletStyle(editor: Editor, style: BulletStyle) {
  if (!selectedList(editor)) editor.commands.toggleBulletList();
  const list = selectedList(editor);
  if (!list) return;
  const { tr } = editor.state;
  list.node.descendants((node, offset) => {
    if (node.type.name === "bulletList" && node.attrs.bulletStyle) {
      tr.setNodeAttribute(list.pos + 1 + offset, "bulletStyle", null);
    }
  });
  // Mixed is only written where it has to override a styled parent list.
  tr.setNodeAttribute(list.pos, "bulletStyle",
    style === "mixed" && !inheritedStyle(editor, list.depth) ? null : style);
  editor.view.dispatch(tr);
}
