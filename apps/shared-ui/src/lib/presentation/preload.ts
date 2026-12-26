import { isNativeHost } from "../backend";
import { openDocumentSession } from "../document-session";
import type { DocumentRecord } from "../documents";
import { fileViewer } from "../file-viewer";

let scheduled = false;
const { load: loadPresentationEditor, viewer: PresentationViewer } = fileViewer(async () => {
  const module = await import("../../components/presentation-editor");
  performance.mark("pptx:module-ready");
  return module;
});
export { PresentationViewer };

export function preloadPresentation() {
  if (isNativeHost()) return;
  void loadPresentationEditor().then(module => module.preloadPresentationEngine()).catch(() => {});
}
function preloadPresentationBytes(bytes: Uint8Array) {
  if (isNativeHost()) return;
  void loadPresentationEditor().then(module => module.preloadPresentationBytes(bytes)).catch(() => {});
}
/** Only file lists call this: editor code never competes with typing in a note. */
export function schedulePresentationPreload() {
  if (scheduled || isNativeHost()) return;
  scheduled = true;
  if (typeof requestIdleCallback === 'function') requestIdleCallback(preloadPresentation);
  else setTimeout(preloadPresentation, 0);
}

/** Start the existing receipt-aware session read on the open gesture, alongside code loading. */
export function startPresentationRead(doc: DocumentRecord) {
  if (doc.kind !== 'pptx' || !doc.available || isNativeHost()) return;
  preloadPresentation();
  const session = openDocumentSession(doc);
  void preparePresentation(session, doc).finally(() => session.release());
}

export async function preparePresentation(session: ReturnType<typeof openDocumentSession>, doc: DocumentRecord) {
  await session.refresh(doc);
  const bytes = session.getSnapshot().bytes;
  if (bytes) preloadPresentationBytes(bytes);
}
