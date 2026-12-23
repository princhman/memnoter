import { toast } from "sonner";
import type { WordControlsProps, useWordModel } from "./shared";

// Capture scope and properties together. A dialog can outlive a session or
// a structural edit, even when the new document has the same section count.
export function captureSection(editor: WordControlsProps["editor"], model: ReturnType<typeof useWordModel>) {
  const engine = editor.current?.getEditor();
  const revision = engine?.getCanonicalCommittedVersion();
  const state = engine?.getState();
  if (!engine || !model || !revision || !state || editor.current?.getEditorRef()?.getActiveView()?.composing) return null;
  let index = 0;
  state.doc.forEach((node, offset) => {
    if (offset + node.nodeSize <= state.selection.from && node.type.name === "paragraph" && node.attrs._sectionProperties) index++;
  });
  const document = model.package.document;
  return {
    properties: document.sections?.[index]?.properties ?? document.finalSectionProperties,
    multiSection: (document.sections?.length ?? 0) > 1,
    apply(scope: "all" | "section", patch: Parameters<NonNullable<typeof engine>["applyCanonicalSectionProperties"]>[0]) {
      const result = editor.current?.getEditor() === engine
        ? engine.applyCanonicalSectionProperties(patch, { section: scope === "all" ? "all" : index, revision })
        : null;
      if (result?.status === "applied") return true;
      toast.error(result?.message ?? "The document changed. Open page setup again.");
      return false;
    },
  };
}
