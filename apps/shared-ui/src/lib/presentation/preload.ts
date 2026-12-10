import { isNativeHost } from "../backend";
import { openWordDocument } from "../word-document-session";
import type { DocumentRecord } from "../documents";
import { createElement, useEffect, useSyncExternalStore, type ComponentProps } from 'react';

type EditorModule = typeof import('../../components/presentation-editor');
type Loaded = { kind: 'loading' } | { kind: 'ready'; module: EditorModule } | { kind: 'error'; error: Error };
let snapshot: Loaded = { kind: 'loading' };
let editorModule: Promise<EditorModule> | undefined;
let scheduled = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getSnapshot = () => snapshot;
function publish(value: Loaded) { snapshot = value; for (const listener of listeners) listener(); }
export function loadPresentationEditor() {
  return editorModule ??= import('../../components/presentation-editor').then(module => {
    performance.mark('pptx:module-ready');
    publish({ kind: 'ready', module }); return module;
  }).catch(error => {
    editorModule = undefined;
    publish(listeners.size ? { kind: 'error', error: error instanceof Error ? error : new Error(String(error)) } : { kind: 'loading' });
    throw error;
  });
}
/** A normal loading view avoids Suspense's minimum fallback delay on an already cached import. */
export function PresentationViewer(props: ComponentProps<EditorModule['default']>) {
  const loaded = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => { void loadPresentationEditor().catch(() => {}); }, []);
  if (loaded.kind === 'error') throw loaded.error;
  return loaded.kind === 'ready' ? createElement(loaded.module.default, props) : createElement('p', { className: 'p-8 text-center text-sm text-muted-foreground' }, 'Loading document…');
}
export function preloadPresentation() {
  if (isNativeHost()) return;
  void loadPresentationEditor().then(module => module.preloadPresentationEngine()).catch(() => {});
}
export function preloadPresentationBytes(bytes: Uint8Array) {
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
  const session = openWordDocument(doc);
  void session.refresh(doc).then(() => { const bytes = session.getSnapshot().bytes; if (bytes) preloadPresentationBytes(bytes); }).finally(() => session.release());
}
