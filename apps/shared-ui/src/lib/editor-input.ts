import { NodeSelection, type Selection } from "@tiptap/pm/state";
import { isImageNode } from "./cards.ts";

// A conversion through textBetween would silently drop these attachments.
export function selectionContainsImage(selection: Selection): boolean {
  if (selection.empty) return false;
  let found = false;
  selection.$from.doc.nodesBetween(selection.from, selection.to, node => {
    if (isImageNode(node)) found = true;
    return !found;
  });
  return found;
}

// Atom widgets have no caret to type into. Keep text input available for real
// text selections, including the editable source inside math nodes.
export function suppressesTextInput(selection: Selection): boolean {
  return selection instanceof NodeSelection && selection.node.isAtom && !selection.node.isText;
}
