import { ArrowLeft } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { documentDownloadName } from "@/lib/document-kinds";
import { queryClient } from "@/lib/query-client";
import { isNewLatexDocument, openedNewLatexDocument } from "@/lib/latex/new-document";
import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { EditorView } from "@codemirror/view";
import { openWordDocument } from "@/lib/word-document-session";
import { renameDocument, revealOrDownloadDocument } from "@/lib/documents";
import { packProject, unpackProject, rememberProjectArchive } from "@/lib/latex/archive";
import { projectSaver } from "@/lib/latex/save";
import type { LatexProject } from "@/lib/latex/project";
import type { PdfViewer } from "@/components/latex-pdf-viewer";
import type { ComponentProps } from "react";
import { isWebHost } from "@/lib/backend";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import { DocumentDownloadStatus } from "../document-download-status";
import LatexEditor from ".";
type Loaded = { project: LatexProject; bytes: Uint8Array; revision: number };
type Session = ReturnType<typeof openWordDocument>;
// Format adapter only: the shared session owns the lease, failed bytes and retries.
function viewModel(loaded: Loaded, session: Session) {
  const { project, bytes } = loaded, initial = { files: new Map(project.files), main: project.mainFile };
  const imports = new Set<Promise<void>>();
  let source: EditorView | null = null, changes = 0, captured = 0;
  let worker: ReturnType<typeof projectSaver> | undefined;
  const serialize = (work: () => Promise<ArrayBuffer>) => {
    const files = new Map(project.files), main = project.mainFile;
    return work().then(bytes => { rememberProjectArchive(bytes, files, main); return bytes; });
  };
  const save = async () => {
    if (source?.composing) source.contentDOM.blur();
    await Promise.all(imports);
    try {
      const promise = serialize(() => (worker ??= projectSaver(bytes, project, initial)).save()); captured = changes;
      return await promise;
    } catch {
      // Keep a lossless canonical capture when the worker is unavailable.
      worker?.dispose(); worker = undefined;
      const promise = serialize(() => packProject(project, { original: { bytes, ...initial }, draft: true })); captured = changes; return promise;
    }
  };
  const change = () => { changes++; session.change(save); };
  return {
    loaded, save, change,
    isComposing: () => !!source?.composing,
    hasPendingChanges: () => !!source?.composing || changes !== captured,
    onSourceView: (view: EditorView | null) => { source = view; },
    trackImport: (work: Promise<void>) => { imports.add(work); change(); void work.finally(() => imports.delete(work)).catch(() => {}); },
    freeze: () => {
      if (source?.composing) source.contentDOM.blur();
    },
    dispose: () => { worker?.dispose(); worker = undefined; },
  };
}
export function LatexDocument({ doc, leading, trailing, fullscreen }: ComponentProps<typeof PdfViewer>) {
  const navigate = useNavigate();
  const [newDocument, setNewDocument] = useState(() => isNewLatexDocument(doc.id));
  const [session] = useState(() => openWordDocument(doc));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [loaded, setLoaded] = useState<Loaded>();
  const [error, setError] = useState<string>();
  const active = loaded?.revision === snapshot.revision && snapshot.bytes ? loaded : undefined;
  const model = useMemo(() => active ? viewModel(active, session) : undefined, [active, session]);
  const [owner, setOwner] = useState<typeof model>();
  useEffect(() => { void session.refresh(doc); }, [session, doc.id, doc.contentId, doc.available]);
  useEffect(() => { if (isWebHost() && !doc.available) requestSyncedFile(doc.contentId); }, [doc.contentId, doc.available]);
  useEffect(() => {
    if (!snapshot.bytes || snapshot.downloading || loaded?.revision === snapshot.revision) return;
    setError(undefined);
    let disposed = false;
    const { bytes, revision } = snapshot;
    void unpackProject(bytes, false, { draft: snapshot.pending }).then(project => {
      if (!disposed && session.getSnapshot().revision === revision) setLoaded({ project, bytes, revision });
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [session, snapshot.revision, snapshot.downloading, loaded?.revision]);
  // This controller remains mounted while revisions decode. In particular, a
  // StrictMode view remount must not release and reacquire a new session revision.
  useLayoutEffect(() => {
    if (!model) return;
    let live = true, waiting: Promise<boolean> | null = null;
    const claim = () => {
      if (!live) return;
      setOwner(session.attach(model.save, model.hasPendingChanges, model.loaded.bytes, model.isComposing) ? model : undefined);
      if (session.saving && waiting !== session.saving) { waiting = session.saving; void waiting.finally(claim); }
    };
    claim(); const remove = session.subscribe(claim);
    return () => { live = false; remove(); model.freeze(); void session.detach(model.save).finally(model.dispose); };
  }, [session, model]);
  useEffect(() => {
    const hide = () => { if (document.hidden) void session.flush(true); };
    const pagehide = () => { void session.flush(true); };
    const unload = (event: BeforeUnloadEvent) => {
      if (!session.getSnapshot().pending && !model?.hasPendingChanges()) return;
      event.preventDefault(); event.returnValue = ""; void session.flush(true);
    };
    document.addEventListener("visibilitychange", hide); window.addEventListener("pagehide", pagehide); window.addEventListener("beforeunload", unload);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("pagehide", pagehide); window.removeEventListener("beforeunload", unload); };
  }, [session, model]);
  const waiting = isWebHost() && !doc.available && !snapshot.bytes;
  if (error || !model || waiting) {
    const problem = error ?? snapshot.error;
    return <div className="latex-editor flex h-full min-h-0 flex-col">
      <header className="latex-reader-header flex min-h-10 shrink-0 items-center gap-2 px-3">
        {leading ?? <ToolButton label="Back to files" onClick={() => { void navigate({ to: "/files" }); }}><ArrowLeft /></ToolButton>}
        <span className="flex-1" />
        {trailing}
      </header>
      {waiting && !problem ? <DocumentDownloadStatus size={doc.size} /> : <p className="overflow-y-auto p-8 text-center text-sm text-muted-foreground [overflow-wrap:anywhere]" role={problem ? "alert" : "status"}>{problem ?? "Opening project…"}</p>}
    </div>;
  }
  return <>
    {snapshot.error && <p role="alert" className="shrink-0 px-3 py-1 text-sm text-destructive [overflow-wrap:anywhere]">{snapshot.error}</p>}
    <LatexEditor key={model.loaded.revision} documentId={doc.id} project={model.loaded.project} readOnly={owner !== model} onSourceView={model.onSourceView} fullscreen={fullscreen} selectPlaceholder={newDocument} onOpened={() => { openedNewLatexDocument(doc.id); setNewDocument(false); }} initialName={doc.name} leading={leading} trailing={trailing} trackImport={model.trackImport} onReveal={() => revealOrDownloadDocument(() => session.flushForDownload())} onRename={async name => { await renameDocument({ id: doc.id, name: documentDownloadName(name, "latex") }); await queryClient.invalidateQueries({queryKey:["documents"]}); }} onChange={model.change} onClose={() => { void navigate({ to: "/files" }); }} />
  </>;
}
