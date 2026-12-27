import { NodeSelection, type Selection } from "@tiptap/pm/state";

export const paintedImage = ":is(.layout-run-image, .layout-block-image, .layout-page-floating-image, .layout-cell-floating-image, .layout-run:has(> .layout-run-image))";

export function selectedWordImage(selection?: Selection) {
  return selection instanceof NodeSelection && selection.node.type.name === "image" ? selection : null;
}
