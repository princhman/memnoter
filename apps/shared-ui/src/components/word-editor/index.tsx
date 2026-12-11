import { wordKeys, matchesWordShortcut } from "./shortcuts";
import { useWordFind } from "./find-bar";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DocxEditor, loadFolioMessages, type DocxEditorProps, type EditorMode, type DocxEditorRef } from "@stll/folio-react";
import { renderAllPagesNow } from "@stll/folio-core/layout-painter/renderPage";
import { IntlProvider } from "use-intl";
import { downloadDocument, printDocument, type DocumentRecord } from "@/lib/documents";
import { backgroundWordSave } from "@/lib/word-background-save";
import { openWordDocument } from "@/lib/word-document-session";
import { isWriteAdmitted, watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import "@stll/folio-react/editor.css";
import "@stll/folio-react/standalone.css";
import "./word-editor.css";
import "./header-footer.css";
import { createPortal, flushSync } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { PanelRight, ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { openPdfPane } from "@/lib/pdf-pane";
import { wordCaptionFields } from "@/lib/word-caption-fields";
import { updateTableOfContents } from "./table-of-contents";
import { connectChecklist } from "./checklist";
import { connectImageTransactions } from "./image-transactions";
import { folioComponents } from "./folio-components";
import { ReviewTools } from "./review";
import { WordHistory } from "./toolbar/document-controls";
import { WordToolbar, WordDocumentControls, type WordControlsProps } from "./toolbar";
const engineMessages = await loadFolioMessages("en");
const messages = { ...engineMessages, folio: { ...engineMessages.folio, comments: { ...(typeof engineMessages.folio.comments === "object" ? engineMessages.folio.comments : {}), replyPlaceholder: "Reply" } } };
const wordAuthor = "You";
const scrollPositions = new Map<string, number>();
function previewMetafiles(root: HTMLElement) {
  const picturePreviews = new Map<string, Promise<string | null>>();
  const seen = new WeakSet<HTMLImageElement>();
  let stopped = false;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const image = entry.target;
      if (!entry.isIntersecting || !(image instanceof HTMLImageElement)) continue;
      observer.unobserve(image);
      const source = image.src;
      let preview = picturePreviews.get(source);
      if (!preview) {
        preview = (async () => {
          const bytes = await (await fetch(source)).arrayBuffer();
          const { convertMetafileToDataUrl, getMetafileInfo } = await import("emf-converter");
          const info = await getMetafileInfo(bytes, { maxRecords: 50_000 });
          if (info?.format === "emf" && info.recordCount <= 2) return null;
          return convertMetafileToDataUrl(bytes, { maxWidth: 2048, maxHeight: 2048, maxCanvasDimension: 2048, maxRecords: 50_000 });
        })().catch(() => null);
        picturePreviews.set(source, preview);
      }
      void preview.then(value => {
        if (stopped || !image.isConnected || image.src !== source) return;
        image.src = value ?? `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${image.width || 320}" height="${image.height || 180}"><rect width="100%" height="100%" fill="#f4f4f4"/><text x="50%" y="50%" text-anchor="middle" fill="#737373" font-family="sans-serif" font-size="14">Picture can’t be shown</text></svg>`)}`;
        if (!value) image.alt = "Picture can’t be shown";
      });
    }
  }, { root, rootMargin: "200px" });
  const scan = () => root.querySelectorAll("img").forEach(image => {
    if (seen.has(image) || !/^data:image\/(?:x-)?(?:emf|wmf)[;,]/i.test(image.src)) return;
    seen.add(image); observer.observe(image);
  });
  scan();
  const mutations = new MutationObserver(scan);
  mutations.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["src"] });
  return () => { stopped = true; mutations.disconnect(); observer.disconnect(); };
}
function centerTextColumn(instance: DocxEditorRef) {
  const root = instance.getScrollRoot();
  const page = root?.querySelector<HTMLElement>(".layout-page");
  const geometry = instance.getEditor()?.getLayout()?.pages[0];
  if (!root || !page || !geometry) return;
  const textCenter = (geometry.size.w + geometry.margins.left - geometry.margins.right) / 2;
  const pageLeft = page.getBoundingClientRect().left - root.getBoundingClientRect().left + root.scrollLeft;
  root.scrollLeft = Math.max(0, pageLeft + textCenter * instance.getZoom() - root.clientWidth / 2);
}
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
  const documentControls = <WordDocumentControls {...props} beside={beside} paneHistory={!fullscreen} />;
  const historyHost = fullscreen ? document.getElementById("history-actions") : null;
  return <>{historyHost && createPortal(<WordHistory {...props} />, historyHost)}{fullscreen && header ? createPortal(<>{tools}{documentControls}</>, header) : <div className="word-reader-tools">{tools}{title && <span className="word-reader-title">{title}</span>}{documentControls}</div>}<WordToolbar {...props} /></>;
}
type WordEditorProps = { doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode };
export function WordEditor(props: WordEditorProps) { return <WordEditorSession key={props.doc.id} {...props} />; }
function WordEditorSession({ doc, fullscreen, leading, trailing }: WordEditorProps) {
  const navigate = useNavigate();
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHeader(fullscreen ? document.getElementById("pdf-toolbar") : null); }, [fullscreen]);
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
  const store = useMemo(selectionStore, [session]);
  const historyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshHistory = useCallback(() => {
    const folio = editor.current?.getEditor();
    store.updateHistory(folio?.canUndo() ?? false, folio?.canRedo() ?? false);
  }, [store]);
  useEffect(() => () => { if (historyTimer.current !== null) clearTimeout(historyTimer.current); }, []);
  const [zoom, setZoom] = useState(100);
  const [fitWidth, setFitWidth] = useState(true);
  const fit = useRef(true);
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
  const serializer = useCallback(async (mode: "background" | "immediate") => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    // Blur lets Folio commit the native composition before a closing capture.
    if (view?.composing) view.dom.blur();
    if (mode === "background" && backgroundSave.current) {
      try { return await backgroundSave.current.save(); }
      catch { /* The canonical editor remains the lossless fallback. */ }
    }
    return editor.current?.save() ?? null;
  }, []);
  const isComposing = useCallback(() => !!editor.current?.getEditorRef()?.getActiveView()?.composing, []);
  const hasPendingChanges = useCallback(() => isComposing() || (editor.current?.hasPendingChanges() ?? false), [isComposing]);
  const fitPages = useCallback(() => {
    const instance = editor.current;
    const host = instance?.getScrollRoot();
    if (!host || !instance) return;
    if (fit.current) {
      const pageWidth = Math.max(0, ...Array.from(host.querySelectorAll<HTMLElement>(".layout-page"), page => page.offsetWidth));
      if (pageWidth) {
        const layout = instance.getEditor()?.getLayout();
        const textWidth = Math.max(0, ...(layout?.pages ?? []).map(page => page.size.w - page.margins.left - page.margins.right));
        const width = !fullscreen && textWidth ? textWidth : pageWidth;
        const value = Math.min(1, Math.max(.1, Math.floor((host.clientWidth - (fullscreen ? 32 : 24)) / width * 100) / 100));
        if (Math.abs(value - instance.getZoom()) > .005) instance.setZoom(value);
        if (!fullscreen) requestAnimationFrame(() => requestAnimationFrame(() => centerTextColumn(instance)));
      }
    }
    setZoom(Math.round(instance.getZoom() * 100));
  }, [fullscreen]);
  const scroll = useRef(scrollPositions.get(doc.id) ?? 0);
  const buffer = useMemo(() => state.bytes, [session, state.revision]);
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
  const { openFind, openReplace, onResult: onFindResultChange, bar: findBar, navigation: findNavigation } = useWordFind(editor, blocked || !owned || state.downloading || mode === "viewing");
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
  }, [fitPages, ready]);
  useLayoutEffect(() => {
    if (!ready) return;
    editor.current?.getEditorRef()?.getActiveView()?.focus();
    const root = editor.current?.getScrollRoot();
    if (root) root.scrollTop = scroll.current;
    if (!fullscreen && fit.current && editor.current) centerTextColumn(editor.current);
  }, [ready, fullscreen]);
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
          if (!fullscreen && fit.current && editor.current) centerTextColumn(editor.current);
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
  }, [fitPages, fullscreen, buffer, password, refreshHistory]);
  const [comments, setComments] = useState(false);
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
    void session.detach(serializer);
    initialLayoutReadyOff.current?.(); initialLayoutReadyOff.current = null;
    backgroundSave.current?.dispose(); backgroundSave.current = null; backgroundView.current = null;
  }, [session, serializer]);
  const controls: ChromeControls = {
    filename: doc.name, ready, findNavigation, editor, mode, setMode, disabled: blocked || !owned || state.downloading,
    outline, setOutline, ruler, setRuler, comments,
    setComments: value => { setComments(value); editor.current?.setCommentsOpen(value); }, zoom, fitWidth,
    onZoom: value => { fit.current = false; setFitWidth(false); editor.current?.setZoom(value); setZoom(Math.round(value * 100)); },
    onFitWidth: () => { fit.current = true; setFitWidth(true); fitPages(); },
    onComment: () => { editor.current?.addComment(); setComments(true); },
    onDownload: async () => { if (await session.flush()) await downloadDocument({ id: doc.id }); },
    onPrint: () => { void printPages(editor.current); },
  };
  const beside = fullscreen && <ToolButton label="Open beside note" onClick={() => { openPdfPane(doc.moduleId!, doc.id); void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId! } }); }}><span className="relative"><PanelRight /><ArrowUpRight strokeWidth={3} className="absolute -right-1 -bottom-1 size-2.5 rounded-full bg-background" /></span></ToolButton>;
  const tools = <>{leading}{trailing}</>;
  const placeholder = <div className="word-loading" aria-label="Opening document"><div className="word-loading-page" /></div>;
  return <IntlProvider locale="en" messages={messages}><div className="word-editor flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <Chrome store={store} controls={controls} tools={tools} beside={beside} header={header} fullscreen={fullscreen} title={leading ? "" : doc.name} />
    {!owned && <p className="px-3 py-1 text-xs text-muted-foreground">Open for editing in another pane</p>}
    {state.error && !state.bytes && <div className="word-load-error"><p>{state.error}</p><Button variant="ghost" onClick={() => { void session.refresh(doc); }}>Try again</Button></div>}
    <div ref={viewport} onFocusCapture={event => {
      const target = event.target;
      const slot = target.closest<HTMLElement>(".paged-editor__hidden-hf-pm [data-hf-r-id]");
      const rId = slot?.dataset.hfRId;
      if (!rId) return;
      const view = editor.current?.getEditorRef()?.getHfView(rId);
      if (!view || view.dom !== target || !view.editable) return;
      const viewportElement = event.currentTarget;
      // Folio paints the header/footer selection only after a selection transaction.
      // Opening the story by double-click focuses it without sending one.
      requestAnimationFrame(() => {
        const pages = viewportElement.querySelector(".paged-editor--hf-editing");
        if (!pages || view.isDestroyed || !view.hasFocus()) return;
        if (pages.querySelector('[data-testid="hf-caret"], [data-testid="hf-selection-rect"]')) return;
        view.dispatch(view.state.tr.setSelection(view.state.selection));
      });
    }} onBeforeInputCapture={event => {
      if (!isWriteAdmitted() || session.getSnapshot().downloading || !owned) { event.preventDefault(); event.stopPropagation(); }
    }} onKeyDownCapture={event => {
      if (!isWriteAdmitted() || session.getSnapshot().downloading || !owned) { event.preventDefault(); event.stopPropagation(); }
    }} onKeyDown={event => {
      // Folio’s document listener also handles Find and its legacy Replace chord.
      // Keep those presses out of Folio when focus is in a reply or other field.
      if (matchesWordShortcut(event.nativeEvent, wordKeys.find) || matchesWordShortcut(event.nativeEvent, "Mod-h")) event.stopPropagation();
    }} onWheelCapture={event => {
      if (!event.ctrlKey && !event.metaKey) return;
      fit.current = false; setFitWidth(false);
      requestAnimationFrame(() => { if (editor.current) setZoom(Math.round(editor.current.getZoom() * 100)); });
    }} className="word-viewport relative flex min-h-0 min-w-0 flex-1">
      {ready && comments && <ReviewTools editor={editor} source={session} author={wordAuthor} onChange={changed} disabled={blocked || !owned || state.downloading || mode === "viewing"} />}
      {!ready && !firstPage && !loadError && placeholder}
      {loadError && <div className="word-load-error" role="alert"><p>{/password|encrypt/i.test(loadError) ? "This document needs a password." : "This document could not be opened. It may be damaged or unsupported."}</p>{/password|encrypt/i.test(loadError) && <form onSubmit={event => { event.preventDefault(); setLoadError(null); setPassword(passwordInput); }}><input type="password" autoFocus aria-label="Document password" value={passwordInput} onChange={event => setPasswordInput(event.target.value)} /><Button type="submit">Open</Button></form>}<Button variant="ghost" onClick={() => { void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId! } }); }}>Back to notes</Button></div>}
      {findBar}
      {state.bytes && <div className="word-engine" inert={!ready} style={{ visibility: loadError || !ready && !firstPage ? "hidden" : undefined, pointerEvents: !ready ? "none" : undefined }}><DocxEditor key={`${doc.id}-${state.revision}-${password ?? ""}`} ref={attach} derivedFields={wordCaptionFields} author={wordAuthor} password={password} loadingIndicator={placeholder} onError={error => { if (!ready) setLoadError(error.message); }} onFontsLoaded={fontsLoaded} components={folioComponents} accessibleName={doc.name} documentBuffer={buffer} initialScrollTop={scroll.current} onScrollTopChange={value => { if (readyRef.current) { scroll.current = value; scrollPositions.set(doc.id, value); } }} onPrint={() => { void printPages(editor.current); }} mode={mode} onModeChange={setMode} showOutline={outline} outlineDepth="all" showRuler={ruler} onFindResultChange={onFindResultChange} onSelectionChange={store.update} showToolbar={false} showZoomControl={false} showPrintButton={false} autoOpenReviewSidebar={false} showReviewControls={false} initialZoom={fullscreen && fitWidth ? "fit-width" : zoom / 100} keyboardShortcuts="editor" readOnly={blocked || !owned || state.downloading} customContextMenuItems={[{ id: "update-toc", label: "Update table of contents" }]} onCustomContextAction={(id, range) => { if (id === "update-toc") updateTableOfContents(editor.current, range.from); }} onEditorViewReady={viewReady} onCanonicalHistory={changed} onCommentsChange={commentsChanged} /></div>}
    </div>
  </div></IntlProvider>;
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
  const paperSizes = Array.from(copy.querySelectorAll<HTMLElement>(".layout-page"), (page, index) => {
    page.style.page = `word-page-${index}`;
    return `@page word-page-${index} { size: ${page.style.width || `${width}px`} ${page.style.height || `${height}px`}; margin: 0; }`;
  }).join("\n");
  sheet.textContent = `${paperSizes} #word-print { display: none; } @page { size: ${width}px ${height}px; margin: 0; } @media print {
    html, body { margin: 0 !important; padding: 0 !important; height: auto !important; overflow: visible !important; background: white !important; }
    body > *:not(#word-print) { display: none !important; }
    #word-print, #word-print .paged-editor__pages { display: block !important; width: auto !important; height: auto !important; padding: 0 !important; margin: 0 !important; transform: none !important; background: white !important; }
    #word-print { --doc-canvas: white; --doc-canvas-text: black; --doc-text: black; }
    #word-print * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    #word-print .layout-page { margin: 0 !important; transform: none !important; box-shadow: none !important; border: 0 !important; break-after: page; break-inside: avoid; }
    #word-print .layout-page:last-child { break-after: auto; }
  }`;
  document.head.append(sheet); document.body.append(container);
  const cleanup = () => { container.remove(); sheet.remove(); window.removeEventListener("afterprint", cleanup); cleanPrint = undefined; };
  cleanPrint = cleanup;
  window.addEventListener("afterprint", cleanup, { once: true });
  await document.fonts.ready;
  try { await printDocument(); } catch (error) { cleanup(); throw error; }
}
