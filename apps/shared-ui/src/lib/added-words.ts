import type { Transaction } from "@tiptap/pm/state";
import type { Node } from "@tiptap/pm/model";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

// Include the characters on either side so typing the rest of an existing
// word doesn't count as another word. Only inspect the replaced range.
function words(doc: Node, from: number, to: number) {
  const text = doc.textBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), " ");
  return text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
}

export function addedWords(tr: Transaction) {
  if (!tr.docChanged || tr.getMeta(ySyncPluginKey)?.isChangeOrigin || tr.getMeta("uiEvent") === "drop") return 0;
  let delta = 0;
  tr.mapping.maps.forEach((map, i) => {
    map.forEach((a, b, c, d) => {
      delta += words(tr.docs[i + 1] ?? tr.doc, c, d) - words(tr.docs[i], a, b);
    });
  });
  return Math.max(0, delta);
}
