import { createContext, useContext } from "react";
import { toast } from "sonner";
import { capabilities } from "@/lib/backend";
import { drawPicture } from "@/lib/document-drawing";

/** The module of the open Word, slide or LaTeX document; drawings are saved there. */
export const DocumentModuleContext = createContext<string | null>(null);

/**
 * Opens the drawing sheet, blank or on an earlier drawing's ink, and resolves
 * to the drawn PNG or null. The hook is null when drawing is unavailable.
 */
export function useDrawPicture() {
  const moduleId = useContext(DocumentModuleContext);
  if (!moduleId || !capabilities.drawing) return null;
  return (ink?: Uint8Array | null) => drawPicture(moduleId, ink).catch((error: unknown) => {
    toast.error(error instanceof Error ? error.message : String(error));
    return null;
  });
}
