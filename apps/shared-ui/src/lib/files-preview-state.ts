import { windowViewStorage } from "./backend";

const previewKey = (moduleId?: string) => moduleId ? `files-preview:module:${moduleId}` : "files-preview:all";

export function readFilesPreview(moduleId?: string) {
  try { return windowViewStorage().getItem(previewKey(moduleId)); }
  catch { return null; }
}

export function writeFilesPreview(moduleId: string | undefined, id: string | null) {
  try {
    if (id === null) windowViewStorage().removeItem(previewKey(moduleId));
    else windowViewStorage().setItem(previewKey(moduleId), id);
  } catch { /* Storage may be unavailable. */ }
}
