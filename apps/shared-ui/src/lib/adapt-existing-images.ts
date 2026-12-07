import * as Y from "yjs";
import { call } from "./backend";
import { appendSavedUpdate, applySavedContent, reconcileContent, type ContentUpdate, type GetContentResponse } from "./content";
import { isNoteFromNewerVersion } from "./editor-schema";
import { isStaticRaster } from "./image-correction";
import { flushSaves } from "./saves";
import type { Module } from "./types";
import { assertWritable, writeOperation } from "./write-lifecycle";

export function adaptExistingImages() {
  return writeOperation(async permit => {
    if (!await flushSaves()) throw new Error("Save pending note edits and try again.");
    const modules = await call<Module[]>("modules");

    for (const { id: moduleId } of modules) {
      const saved = await call<GetContentResponse>("get_content", { moduleId });
      const content = reconcileContent(moduleId, saved);
      const files = new Map(content.files.map(file => [file.id, file.file_type]));
      const doc = new Y.Doc();

      try {
        applySavedContent(doc, content);
        if (doc.store.pendingStructs || doc.store.pendingDs || isNoteFromNewerVersion(doc)) continue;

        const eligible = new Map<string, boolean>();
        const images: Y.XmlElement<Record<string, string | boolean>>[] = [];
        for (const node of doc.getXmlFragment("default").createTreeWalker(() => true)) {
          if (!(node instanceof Y.XmlElement) || (node.nodeName !== "image" && node.nodeName !== "inlineImage")) continue;
          // A PDF quote points to its source and displays a separate saved raster.
          if (node.getAttribute("adaptive") || node.getAttribute("drawing")) continue;
          const fileId = node.getAttribute("fileId");
          if (typeof fileId !== "string") continue;
          const type = files.get(fileId);
          if (type !== "image/jpeg" && type !== "image/png" && type !== "image/webp") continue;

          if (!eligible.has(fileId)) {
            if (type === "image/jpeg") {
              eligible.set(fileId, true);
            } else {
              const file = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId, fileId });
              eligible.set(fileId, await isStaticRaster(new Blob([Uint8Array.from(file.bytes)], { type: file.file_type })));
            }
          }
          if (eligible.get(fileId)) images.push(node as Y.XmlElement<Record<string, string | boolean>>);
        }
        if (!images.length) continue;

        // Persist only the existing display attribute, using the same original
        // file reference and renderer as the per-image Adapt to theme action.
        let update: Uint8Array | undefined;
        doc.once("update", bytes => { update = bytes; });
        doc.transact(() => images.forEach(node => node.setAttribute("adaptive", true)));
        if (!update) continue;

        assertWritable(permit);
        const receipt = await call<ContentUpdate>("add_update", { moduleId, bytes: Array.from(update) });
        appendSavedUpdate(moduleId, receipt);
      } finally {
        doc.destroy();
      }
    }
  });
}
