import type { WordControlsProps } from "./shared";

export function caretSectionIndex(editor: WordControlsProps["editor"]) {
  const state = editor.current?.getEditor()?.getState();
  if (!state) return 0;
  let index = 0;
  state.doc.forEach((node, offset) => {
    if (offset + node.nodeSize <= state.selection.from && node.type.name === "paragraph" && node.attrs._sectionProperties) index++;
  });
  return index;
}
