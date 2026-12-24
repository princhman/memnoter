import { readDocumentZoom, saveDocumentZoom } from "@/lib/document-zoom";
import { previewMetafiles, preparePrintImages } from "./metafiles";
import { wordKeys, matchesWordShortcut } from "./shortcuts";
import { useWordFind } from "./find-bar";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DocxEditor, loadFolioMessages, type DocxEditorProps, type EditorMode, type DocxEditorRef } from "@stll/folio-react";
import { computePanelLayout, PANEL_METRICS } from "@stll/folio-core/panel-layout";
import { renderAllPagesNow } from "@stll/folio-core/layout-painter/renderPage";
import { IntlProvider } from "use-intl";
import { downloadDocument, printDocument, printSheets, type DocumentRecord, type PrintLayout } from "@/lib/documents";
import { isNativeHost } from "@/lib/backend";
import { backgroundWordSave } from "@/lib/word-background-save";
import { openWordDocument } from "@/lib/word-document-session";
import { isWriteAdmitted, watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import "@stll/folio-react/editor.css";
import "@stll/folio-react/standalone.css";
import "./word-editor.css";
import "./header-footer.css";
import { trackHeaderFooterCaret } from "./header-footer-caret";
import { createPortal, flushSync } from "react-dom";
import { DocumentOpenState } from "./document-open-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { wordCaptionFields } from "@/lib/word-caption-fields";
import { updateTableOfContents } from "./table-of-contents";
import { WordReferencesContext, type WordReferences } from "./references-menu";
import { documentCitationStyle, listReferences } from "@/lib/reference-adapter";
import { documentStyle, readDocumentStyle, withDocumentStyle } from "@/lib/document-style";
import { withWordSources } from "@/lib/word-bibliography";
import { connectChecklist } from "./checklist";
import { connectImageTransactions } from "./image-transactions";
import { folioComponents } from "./folio-components";
import { ReviewTools } from "./review";
import { IS_IOS, IS_MAC } from "@/lib/platform";
import { WordHistory } from "./toolbar/document-controls";
import { WordToolbar, WordDocumentControls, type WordControlsProps } from "./toolbar";
const engineMessages = await loadFolioMessages("en");
const messages = {
  ...engineMessages,
  folio: {
    ...engineMessages.folio,
    unsupportedDocxEditDescription: "Editing this file could damage its contents. Download a copy and open it in another editor.",
    comments: { ...(typeof engineMessages.folio.comments === "object" ? engineMessages.folio.comments : {}), replyPlaceholder: "Reply" },
  },
};
const wordAuthor = "You";
const scrollPositions = new Map<string, number>();
type Selection = Parameters<NonNullable<DocxEditorProps["onSelectionChange"]>>[0];
function selectionStore() {
  let snapshot = { selection: null as Selection, canUndo: false, canRedo: false };
  const listeners = new Set<() => void>();
  let latestKey = "null";
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    update: (next: Selection) => {
      const key = JSON.stringify(next);
      if (key === latestKey) return;
      latestKey = key; snapshot = { ...snapshot, selection: next }; listeners.forEach(listener => listener());
    },
    updateHistory: (canUndo: boolean, canRedo: boolean) => {
      if (snapshot.canUndo === canUndo && snapshot.canRedo === canRedo) return;
      snapshot = { ...snapshot, canUndo, canRedo }; listeners.forEach(listener => listener());
    },
  };
}
type ChromeControls = Omit<WordControlsProps, "selection" | "canUndo" | "canRedo">;
function Chrome({ store, controls, header, tools, beside, fullscreen, title }: { store: ReturnType<typeof selectionStore>; controls: ChromeControls; header: HTMLElement | null; tools: ReactNode; beside: ReactNode; fullscreen?: boolean; title: string }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const props = { ...controls, ...snapshot };
  const [zoomInMenu, setZoomInMenu] = useState(false);
  const documentControls = <WordDocumentControls {...props} zoomInMenu={zoomInMenu} beside={beside} paneHistory={!fullscreen || IS_IOS} />;
  const historyHost = fullscreen && !IS_MAC && !IS_IOS ? document.getElementById("history-actions") : null;
  const readerTools = <>{tools}{title && <span className="word-reader-title">{title}</span>}{documentControls}</>;
  const leading = IS_IOS ? readerTools : fullscreen && IS_MAC && <WordHistory {...props} />;
  return <>
    {historyHost && createPortal(<WordHistory {...props} />, historyHost)}
    {!IS_IOS && (fullscreen && header
      ? createPortal(<>{tools}{documentControls}</>, header)
      : <div className="word-reader-tools">{readerTools}</div>)}
    <WordToolbar {...props} setZoomInMenu={setZoomInMenu} leading={leading} />
  </>;
}
type WordEditorProps = { doc: DocumentRecord; fullscreen?: boolean; nativeTools?: boolean; leading?: ReactNode; trailing?: ReactNode };
export function WordEditor(props: WordEditorProps) { return <WordEditorSession key={props.doc.id} {...props} />; }
function WordEditorSession({ doc, fullscreen, nativeTools, leading, trailing }: WordEditorProps) {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHeader(fullscreen && !IS_IOS ? document.getElementById("pdf-toolbar") : null); }, [fullscreen]);
  const session = useMemo(() => openWordDocument(doc), [doc.id]);
  // Saves replace reopening bytes; this mounted editor changes input on revision.
  const readDisplayState = useMemo(() => {
    let previous = session.getSnapshot();
    return () => {
      const next = session.getSnapshot();
      if (next.revision === previous.revision && next.downloading === previous.downloading &&
        (next.bytes === null) === (previous.bytes === null) &&
        (next.bytes ? null : next.error) === (previous.bytes ? null : previous.error)) return previous;
      previous = next;
      return next;
    };
  }, [session]);
  const state = useSyncExternalStore(session.subscribe, readDisplayState);
  const editor = useRef<DocxEditorRef>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const host = viewport.current;
    if (host) return trackHeaderFooterCaret(host, () => editor.current);
  }, []);
  const store = useMemo(selectionStore, [session]);
  const historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshHistory = useCallback(() => {
    const folio = editor.current?.getEditor();
    store.updateHistory(folio?.canUndo() ?? false, folio?.canRedo() ?? false);
  }, [store]);
  useEffect(() => () => { if (historyTimer.current !== null) clearTimeout(historyTimer.current); }, []);
  const [initialZoom] = useState(() => readDocumentZoom(doc.id));
  const [zoom, setZoom] = useState(() => Math.round((initialZoom ?? 1) * 100));
  const [fitWidth, setFitWidth] = useState(initialZoom === null);
  const fit = useRef(initialZoom === null);
  const [ready, setReady] = useState(false);
  const [firstPage, setFirstPage] = useState(false);
  useEffect(() => {
    const host = viewport.current;
    const painted = () => setFirstPage(true);
    host?.addEventListener("painter:first-page", painted);
    return () => host?.removeEventListener("painter:first-page", painted);
  }, []);
  const readyRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState<string>();
  const [passwordInput, setPasswordInput] = useState("");
  const [mode, setMode] = useState<EditorMode>("editing");
  const [blocked, setBlocked] = useState(false);
  const [owned, setOwned] = useState(true);
  const backgroundSave = useRef<ReturnType<typeof backgroundWordSave>>(null);
  const initialLayoutReadyOff = useRef<(() => void) | null>(null);
  const backgroundView = useRef<Parameters<NonNullable<DocxEditorProps["onEditorViewReady"]>>[0]>(null);
  // Folio copies the sources part through saves untouched; once this session
  // cites a module reference, each save adds the sources Word needs for it.
  const cited = useRef(false);
  // The document's own citation style; each save writes it, as Folio keeps no custom properties it did not load.
  const ownStyle = useMemo(() => documentStyle(), [doc.id]);
  const withSources = useCallback(async (bytes: ArrayBuffer | null) => {
    if (!bytes) return bytes;
    try {
      let out = ownStyle.needsWrite ? await withDocumentStyle(bytes, ownStyle.get()) : bytes;
      if (cited.current) out = await withWordSources(out, await listReferences(doc.moduleId), documentCitationStyle(ownStyle));
      return out;
    } catch { return bytes; }
  }, [doc.moduleId, ownStyle]);
  const serializer = useCallback(async (mode: "background" | "immediate") => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    // Blur lets Folio commit the native composition before a closing capture.
    if (view?.composing) view.dom.blur();
    if (mode === "background" && backgroundSave.current) {
      try { return await withSources(await backgroundSave.current.save()); }
      catch { /* The canonical editor remains the lossless fallback. */ }
    }
    return withSources(await editor.current?.save() ?? null);
  }, [withSources]);
  const isComposing = useCallback(() => !!editor.current?.getEditorRef()?.getActiveView()?.composing, []);
  const hasPendingChanges = useCallback(() => isComposing() || (editor.current?.hasPendingChanges() ?? false), [isComposing]);
  const [comments, setComments] = useState(false);
  const commentsVisible = useRef(false);
  commentsVisible.current = comments;
  const fitPages = useCallback(() => {
    const instance = editor.current;
    const host = instance?.getScrollRoot();
    if (!host || !instance) return;
    if (fit.current) {
      const pageWidth = Math.max(0, ...Array.from(host.querySelectorAll<HTMLElement>(".layout-page"), page => page.offsetWidth));
      if (pageWidth && host.clientWidth > 32) {
        // Leave room for a side column when comments fit beside a full-size
        // page. A phone drawer overlays the page and should not resize it.
        const gutter = commentsVisible.current
          ? computePanelLayout({ availableWidth: host.clientWidth, pageWidth, comments: "open", outline: "absent" }).commentsGutter : 0;
        const available = host.clientWidth - gutter - 2 * PANEL_METRICS.pageMargin;
        const value = Math.max(.1, Math.floor(available / pageWidth * 100) / 100);
        if (Math.abs(value - instance.getZoom()) > .005) instance.setZoom(value);
      }
    }
    setZoom(Math.round(instance.getZoom() * 100));
  }, []);
  const scroll = useRef(scrollPositions.get(doc.id) ?? 0);
  const buffer = useMemo(() => state.bytes, [session, state.revision]);
  useEffect(() => {
    if (buffer) readDocumentStyle(buffer).then(style => ownStyle.load(style), () => ownStyle.load(null));
  }, [buffer, ownStyle]);
  // A new source remounts only DocxEditor; its partial page must stay inert.
  useLayoutEffect(() => {
    readyRef.current = false;
    setReady(false);
    setFirstPage(false);
    setLoadError(null);
    initialLayoutReadyOff.current?.(); initialLayoutReadyOff.current = null;
  }, [buffer, password]);
  const loadedBytes = useRef<Uint8Array | null>(null);
  const claim = useCallback(() => {
    // A detached host can finish loading while React prepares the visible pane.
    // It must not take the lease from the document the user can actually edit.
    if (viewport.current?.isConnected && editor.current) setOwned(session.attach(serializer, hasPendingChanges, loadedBytes.current, isComposing));
  }, [session, serializer, hasPendingChanges, isComposing]);
  const { openFind, openReplace, isFindInput, onResult: onFindResultChange, bar: findBar, navigation: findNavigation } = useWordFind(editor, blocked || !owned || state.downloading || mode === "viewing");
  const attach = useCallback((instance: DocxEditorRef | null) => {
    if (instance) { loadedBytes.current = buffer; editor.current = { ...instance, openFind, openReplace }; claim(); }
  }, [claim, openFind, openReplace, buffer]);
  useLayoutEffect(() => { claim(); return session.subscribe(claim); }, [session, claim]);
  useEffect(() => {
    if (!ready) return;
    const host = editor.current?.getScrollRoot(); if (!host) return;
    const observer = new ResizeObserver(fitPages); observer.observe(host);
    fitPages();
    return () => observer.disconnect();
  }, [fitPages, ready, comments]);
  useLayoutEffect(() => {
    if (!ready) return;
    if (!IS_IOS) editor.current?.getEditorRef()?.getActiveView()?.focus();
    const root = editor.current?.getScrollRoot();
    if (root) root.scrollTop = scroll.current;
  }, [ready]);
  const fontsLoaded = useCallback(() => {
    requestAnimationFrame(fitPages);
  }, [fitPages]);
  const changed = useCallback(() => {
    session.change(serializer);
    if (historyTimer.current !== null) clearTimeout(historyTimer.current);
    historyTimer.current = setTimeout(() => { historyTimer.current = null; refreshHistory(); }, 100);
  }, [session, serializer, refreshHistory]);
  const commentsChanged = useCallback(() => { if (editor.current?.hasPendingChanges()) changed(); }, [changed]);
  const viewReady = useCallback<NonNullable<DocxEditorProps["onEditorViewReady"]>>(view => {
    if (!view || !viewport.current?.isConnected) return;
    connectImageTransactions(view, () => editor.current);
    void document.fonts.ready.then(() => requestAnimationFrame(() => {
      if (view.isDestroyed) return;
      if (backgroundView.current !== view) {
        const instance = editor.current;
        backgroundSave.current?.dispose();
        backgroundSave.current = instance && buffer ? backgroundWordSave(instance, buffer, password) : null;
        backgroundView.current = view;
      }
      const show = () => {
        fitPages();
        requestAnimationFrame(() => {
          if (view.isDestroyed) return;
          const root = editor.current?.getScrollRoot();
          if (root) root.scrollTop = scroll.current;
          readyRef.current = true;
          setReady(true);
        });
      };
      const folio = editor.current?.getEditor();
      refreshHistory();
      initialLayoutReadyOff.current?.(); initialLayoutReadyOff.current = null;
      if (folio?.getLayout()) show();
      else if (folio) initialLayoutReadyOff.current = folio.on("layoutComplete", () => {
        initialLayoutReadyOff.current?.(); initialLayoutReadyOff.current = null;
        if (!view.isDestroyed) show();
      });
    }));
  }, [fitPages, buffer, password, refreshHistory]);
  useEffect(() => {
    const host = viewport.current; if (!host) return;
    let visible = false;
    const scan = () => { const next = !!host.querySelector('[data-testid="folio-comments"]'); if (next !== visible) { visible = next; setComments(next); } };
    const observer = new MutationObserver(scan); observer.observe(host, {childList:true, subtree:true});
    return () => observer.disconnect();
  }, []);
  useEffect(() => { const root = viewport.current; if (root) return previewMetafiles(root); }, []);
  const [outline, setOutline] = useState(false);
  const [ruler, setRuler] = useState(false);
  useEffect(() => watchWriteAdmission(value => {
    if (value) {
      // Commit visible IME text before readOnly can reset the native projection.
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (view?.composing) view.dom.blur();
      flushSync(() => setBlocked(true));
    } else setBlocked(false);
  }), []);
  useEffect(() => {
    const root = viewport.current;
    if (root) return connectChecklist(root, () => editor.current, () => !blocked && owned && mode !== "viewing");
  }, [blocked, owned, mode]);

  // Only content receipts affect the loaded bytes; names and other list metadata do not.
  useEffect(() => { void session.refresh(doc); }, [session, doc.id, doc.contentId, doc.available]);
  useEffect(() => { if (state.downloading) requestSyncedFile(doc.contentId); }, [state.downloading, doc.contentId]);
  useEffect(() => {
    const hide = () => { if (document.hidden) void session.flush(true); };
    const pagehide = () => { void session.flush(true); };
    const unload = (event: BeforeUnloadEvent) => {
      if (!session.getSnapshot().pending && !hasPendingChanges()) return;
      event.preventDefault(); event.returnValue = "";
      void session.flush(true);
    };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", pagehide);
      window.removeEventListener("beforeunload", unload);
    };
  }, [session, hasPendingChanges]);
  // Capture the canonical snapshot before the engine's passive cleanup destroys it.
  useLayoutEffect(() => () => {
    void session.detach(serializer, () => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (view?.composing) view.dom.blur();
      const snapshot = editor.current?.getEditor()?.captureCanonicalSave();
      if (!snapshot) return null;
      return async () => {
        const { serializeCanonicalSave } = await import("@stll/folio-core/docx/canonicalSave");
        return (await serializeCanonicalSave({ snapshot })).buffer;
      };
    });
    initialLayoutReadyOff.current?.(); initialLayoutReadyOff.current = null;
    backgroundSave.current?.dispose(); backgroundSave.current = null; backgroundView.current = null;
  }, [session, serializer]);
  const controls: ChromeControls = {
    filename: doc.name, ready, findNavigation, editor, mode, setMode, disabled: blocked || !owned || state.downloading,
    outline, setOutline, ruler, setRuler, comments,
    setComments: value => { setComments(value); editor.current?.setCommentsOpen(value); }, zoom, fitWidth,
    onZoom: value => { saveDocumentZoom(doc.id, value); fit.current = false; setFitWidth(false); editor.current?.setZoom(value); setZoom(Math.round(value * 100)); },
    onFitWidth: () => { saveDocumentZoom(doc.id, null); fit.current = true; setFitWidth(true); fitPages(); },
    onComment: () => { editor.current?.addComment(); setComments(true); },
    onDownload: async () => { await downloadDocument({ id: await session.flushForDownload() }); },
    onPrint: () => { void printPages(editor.current); },
  };
  const needsPassword = !!loadError && /password|encrypt/i.test(loadError);
  const references = useMemo<WordReferences>(() => ({ moduleId: doc.moduleId, sourceBytes: () => session.getSnapshot().bytes ?? null, onCited: () => { cited.current = true; }, style: ownStyle, onStyleChanged: changed }), [doc.moduleId, session, ownStyle, changed]);
  const readError = !state.bytes && !state.downloading ? state.error : null;
  const waiting = !state.bytes && !doc.available && !readError;
  const placeholder = <div className="word-loading" role="status" aria-label="Opening document"><div className="word-loading-page" /></div>;
  return <IntlProvider locale="en" messages={messages}><WordReferencesContext.Provider value={references}><div data-word-ios={IS_IOS || undefined} className="word-editor flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <Chrome store={store} controls={controls} tools={leading} beside={trailing} header={header} fullscreen={fullscreen} title={leading || nativeTools || (fullscreen && IS_IOS && isNativeHost()) ? "" : doc.name} />
    {ready && !owned && <p className="px-3 py-1 text-xs text-muted-foreground">Open for editing in another pane</p>}
    <div className="relative flex min-h-0 min-w-0 flex-1">
      {(readError || loadError || waiting) && <DocumentOpenState moduleId={doc.moduleId} showBack={!leading}
        waiting={waiting} retry={readError ? () => { void session.refresh(doc); } : undefined}
        message={readError || (waiting ? "Waiting for this document to download…" : needsPassword ? (password ? "That password did not open the document. Try again." : "This document needs a password.") : "This document could not be opened. It may be damaged or unsupported.")}>
        {needsPassword && <form className="flex w-full max-w-xs flex-wrap items-center justify-center gap-2" onSubmit={event => {
          event.preventDefault();
          if (passwordInput && passwordInput !== password) { setLoadError(null); setPassword(passwordInput); setPasswordInput(""); }
        }}>
          <Input className="min-w-24 flex-1 text-foreground" type="password" autoFocus required aria-label="Document password"
            value={passwordInput} onChange={event => setPasswordInput(event.target.value)} />
          <Button type="submit" disabled={!passwordInput || passwordInput === password}>Open</Button>
        </form>}
      </DocumentOpenState>}
    <div ref={viewport} inert={!!(readError || loadError || waiting)} onBeforeInputCapture={event => {
      if (!isFindInput(event.target) && (!isWriteAdmitted() || session.getSnapshot().downloading || !owned)) { event.preventDefault(); event.stopPropagation(); }
    }} onKeyDownCapture={event => {
      if (!isFindInput(event.target) && (!isWriteAdmitted() || session.getSnapshot().downloading || !owned)) { event.preventDefault(); event.stopPropagation(); }
    }} onKeyDown={event => {
      // Folio’s document listener also handles Find and its legacy Replace chord.
      // Keep those presses out of Folio when focus is in a reply or other field.
      if (matchesWordShortcut(event.nativeEvent, wordKeys.find) || matchesWordShortcut(event.nativeEvent, "Mod-h")) event.stopPropagation();
    }} onWheelCapture={event => {
      if (!event.ctrlKey && !event.metaKey) return;
      fit.current = false; setFitWidth(false);
      requestAnimationFrame(() => {
        if (!editor.current || fit.current) return;
        const value = editor.current.getZoom();
        saveDocumentZoom(doc.id, value);
        setZoom(Math.round(value * 100));
      });
    }} className="word-viewport relative flex min-h-0 min-w-0 flex-1">
      {ready && comments && <ReviewTools editor={editor} source={session} author={wordAuthor} onChange={changed} disabled={blocked || !owned || state.downloading || mode === "viewing"} />}
      {!ready && !firstPage && !loadError && !readError && !waiting && placeholder}
      {findBar}
      {state.bytes && <div className="word-engine" inert={!ready} style={{ visibility: loadError || !ready && !firstPage ? "hidden" : undefined, pointerEvents: !ready ? "none" : undefined }}><DocxEditor key={`${doc.id}-${state.revision}-${password ?? ""}`} ref={attach} derivedFields={wordCaptionFields} author={wordAuthor} password={password} loadingIndicator={placeholder} onError={error => { if (!ready) setLoadError(error.message); }} onFontsLoaded={fontsLoaded} components={folioComponents} accessibleName={doc.name} documentBuffer={buffer} initialScrollTop={scroll.current} onScrollTopChange={value => { if (readyRef.current) { scroll.current = value; scrollPositions.set(doc.id, value); } }} onPrint={() => { void printPages(editor.current); }} mode={mode} onModeChange={setMode} showOutline={outline} outlineDepth="all" showRuler={ruler} onFindResultChange={onFindResultChange} onSelectionChange={store.update} showToolbar={false} showZoomControl={false} showPrintButton={false} autoOpenReviewSidebar={false} showReviewControls={false} initialZoom={zoom / 100} keyboardShortcuts="editor" readOnly={blocked || !owned || state.downloading} customContextMenuItems={[{ id: "update-toc", label: "Update table of contents" }]} onCustomContextAction={(id, range) => { if (id === "update-toc") updateTableOfContents(editor.current, range.from); }} onEditorViewReady={viewReady} onCanonicalHistory={changed} onCommentsChange={commentsChanged} /></div>}
    </div>
    </div>
  </div></WordReferencesContext.Provider></IntlProvider>;
}
export default WordEditor;

let cleanPrint: (() => void) | undefined;
async function printPages(instance: DocxEditorRef | null) {
  const pages = instance?.getScrollRoot()?.querySelector<HTMLElement>(".paged-editor__pages");
  if (!pages) return;
  cleanPrint?.();
  renderAllPagesNow(pages);
  const copy = pages.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return;
  copy.querySelectorAll(".selection-overlay, .layout-selection-overlay, .image-selection-overlay, [contenteditable], .folio-caret").forEach(node => {
    if (node.hasAttribute("contenteditable")) node.removeAttribute("contenteditable"); else node.remove();
  });
  const container = document.createElement("div");
  container.id = "word-print"; container.className = "folio-root"; container.append(copy);
  const sheet = document.createElement("style");
  const first = pages.querySelector<HTMLElement>(".layout-page");
  const width = first?.offsetWidth ?? 816; const height = first?.offsetHeight ?? 1056;
  const copies = Array.from(copy.querySelectorAll<HTMLElement>(".layout-page"));
  const originals = pages.querySelectorAll<HTMLElement>(".layout-page");
  const sizes = copies.map((_, index) => ({ width: originals[index]?.offsetWidth || width, height: originals[index]?.offsetHeight || height }));
  let layout: PrintLayout | undefined;
  let paperSizes = "", sheetRules = "";
  if (isNativeHost()) {
    // iOS paginates at one sheet size and ignores @page sizes: put each page
    // on its own sheet of the first page's size and tell the host about it.
    const plan = printSheets(sizes);
    const rotated: number[] = [];
    copies.forEach((page, index) => {
      const { rotate, scale } = plan.sheets[index];
      const box = document.createElement("div"); box.className = "word-print-sheet";
      const frame = document.createElement("div");
      if (rotate) rotated.push(index);
      frame.style.transform = `${rotate ? `translateY(${sizes[index].width * scale}px) rotate(-90deg) ` : ""}scale(${scale})`;
      page.replaceWith(box); frame.append(page); box.append(frame);
    });
    layout = { width: plan.width, height: plan.height, pages: copies.length, rotated };
    sheetRules = `#word-print .word-print-sheet { position: relative !important; overflow: hidden !important; width: ${plan.width}px !important; height: ${plan.height}px !important; break-after: page; break-inside: avoid; }
    #word-print .word-print-sheet:last-child { break-after: auto; }
    #word-print .word-print-sheet > div { position: absolute; left: 0; top: 0; transform-origin: 0 0; }`;
  } else {
    paperSizes = copies.map((page, index) => {
      page.style.page = `word-page-${index}`;
      return `@page word-page-${index} { size: ${page.style.width || `${width}px`} ${page.style.height || `${height}px`}; margin: 0; }`;
    }).join("\n");
  }
  sheet.textContent = `${paperSizes} #word-print { display: none; } @page { size: ${width}px ${height}px; margin: 0; } @media print {
    html, body { margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; background: white !important; }
    body > *:not(#word-print) { display: none !important; }
    #word-print, #word-print .paged-editor__pages { display: block !important; width: auto !important; height: auto !important; padding: 0 !important; margin: 0 !important; transform: none !important; background: white !important; }
    #word-print { --doc-canvas: white; --doc-canvas-text: black; --doc-text: black; }
    #word-print * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    #word-print .layout-page { margin: 0 !important; transform: none !important; box-shadow: none !important; border: 0 !important; break-after: page; break-inside: avoid; }
    #word-print .layout-page:last-child { break-after: auto; }
    ${sheetRules}
  }`;
  document.head.append(sheet); document.body.append(container);
  const cleanup = () => { container.remove(); sheet.remove(); window.removeEventListener("afterprint", cleanup); cleanPrint = undefined; };
  cleanPrint = cleanup;
  window.addEventListener("afterprint", cleanup, { once: true });
  try {
    await Promise.all([document.fonts.ready, preparePrintImages(copy)]);
    if (cleanPrint === cleanup) await printDocument(layout);
  } catch (error) {
    if (cleanPrint === cleanup) cleanup();
    throw error;
  }
}
