import type { Editor } from "@tiptap/core";
import { isImageNode } from "./cards";

// Opens the mask editor on the next picture a note is given, for the insert
// menu's Image occlusion. Saving the picture takes a moment; a request that
// nothing answers goes stale.
const WAIT_MS = 30_000;
const requests = new WeakMap<Editor, { existing: Set<unknown>; at: number }>();

export function requestOcclusion(editor: Editor) {
  const existing = new Set<unknown>();
  editor.state.doc.descendants((node) => { if (isImageNode(node)) existing.add(node.attrs.imageId); });
  requests.set(editor, { existing, at: Date.now() });
}

// Whether this picture is the one asked for, claiming the request if so.
export function claimOcclusion(editor: Editor, imageId: string) {
  const request = requests.get(editor);
  if (!request || request.existing.has(imageId)) return false;
  requests.delete(editor);
  return Date.now() - request.at < WAIT_MS;
}
