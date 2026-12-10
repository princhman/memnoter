import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPptxEditor } from "@pptx-editor.dev/core/editor";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRight, PanelRight } from "lucide-react";
import { openDocument } from "@/lib/word-document-session";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import { openPdfPane } from "@/lib/pdf-pane";
import type { DocumentRecord } from "@/lib/documents";
import { ToolButton } from "../ui/tool-button";
import { PresentationToolbar, PresentationControls, PresentationHistory } from "./toolbar";
import { SlideRail } from "./rail";
import { SpeakerNotes } from "./notes";
import { PresentationContextMenu } from "./context-menu";
import { PresentationShow } from "./slideshow";
import { PresentationFind } from "./find";
import "@pptx-editor.dev/core/styles/editor.css";
import "./presentation-editor.css";

type Props = { doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode };
export default function PresentationEditor(props: Props) { return <PresentationSession key={props.doc.id} {...props} />; }
function PresentationSession({ doc, fullscreen, leading, trailing }: Props) {
  const navigate = useNavigate();
  const session = useMemo(() => openDocument(doc), [doc.id]);
  const read = useMemo(() => {
    let previous = session.getSnapshot();
    return () => {
      const next = session.getSnapshot();
      if (previous.revision !== next.revision || previous.downloading !== next.downloading || (!previous.bytes !== !next.bytes) || previous.error !== next.error) previous = next;
      return previous;
    };
  }, [session]);
  const state = useSyncExternalStore(session.subscribe, read);
  // installPresentationEngine() belongs here once the local fidelity adapter is merged.
  const editor = useMemo(() => createPptxEditor({ zoom: "fit", mode: "view", translate: key => key === "canvas.ariaLabel" ? "Slide canvas" : key }), []);
  const host = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [owned, setOwned] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [header, setHeader] = useState<HTMLElement | null>(null);
  const [history, setHistory] = useState<HTMLElement | null>(null);
  const savedRevision = useRef(0);
  const serializer = useMemo(() => async () => {
    const bytes = editor.save();
    if (!bytes) return null;
    savedRevision.current = editor.snapshot().revision;
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }, [editor]);
  useLayoutEffect(() => {
    setHeader(fullscreen ? document.getElementById("pdf-toolbar") : null);
    setHistory(fullscreen ? document.getElementById("history-actions") : null);
  }, [fullscreen]);
  useEffect(() => watchWriteAdmission(setBlocked), []);
  useEffect(() => { void session.refresh(doc); }, [session, doc]);
  useEffect(() => { if (state.downloading) requestSyncedFile(doc.contentId); }, [state.downloading, doc.contentId]);
  useLayoutEffect(() => {
    if (host.current) editor.attach(host.current);
    return () => { void session.detach(serializer); editor.detach(); };
  }, [editor, session, serializer]);
  useEffect(() => {
    let cancelled = false;
    if (state.bytes) void editor.load(state.bytes).then(result => {
      if (cancelled) return;
      if (!result.ok) { setError("This presentation could not be opened."); return; }
      savedRevision.current = editor.snapshot().revision;
      const claim = () => setOwned(session.attach(serializer, () => editor.snapshot().revision !== savedRevision.current));
      claim(); setOpened(true);
    }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)); });
    return () => { cancelled = true; };
  }, [editor, state.revision, session, serializer]);
  useEffect(() => {
    let revision = editor.snapshot().revision;
    return editor.subscribe(() => {
      const next = editor.snapshot();
      if (next.status === "ready" && next.revision !== revision) {
        revision = next.revision;
        if (session.serializer === serializer) session.change(serializer);
      }
    });
  }, [editor, session, serializer]);
  useEffect(() => {
    const claim = () => { if (editor.snapshot().status === "ready") setOwned(session.attach(serializer, () => editor.snapshot().revision !== savedRevision.current)); };
    return session.subscribe(claim);
  }, [editor, session, serializer]);
  useLayoutEffect(() => { editor.setMode(owned && !blocked ? "edit" : "view"); }, [editor, owned, blocked]);
  useEffect(() => {
    const flush = () => { void session.flush(true); };
    const hidden = () => { if (document.hidden) flush(); };
    const unload = (event: BeforeUnloadEvent) => {
      if (session.getSnapshot().pending || editor.snapshot().revision !== savedRevision.current) { event.preventDefault(); event.returnValue = ""; flush(); }
    };
    document.addEventListener("visibilitychange", hidden); window.addEventListener("pagehide", flush); window.addEventListener("beforeunload", unload);
    return () => { document.removeEventListener("visibilitychange", hidden); window.removeEventListener("pagehide", flush); window.removeEventListener("beforeunload", unload); };
  }, [editor, session]);
  const controls = <PresentationControls editor={editor} doc={doc} flush={() => session.flush(true)} present={() => setPresenting(true)} beside={fullscreen && <ToolButton label="Open beside note" onClick={() => { openPdfPane(doc.moduleId, doc.id); void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId } }); }}><span className="relative"><PanelRight /><ArrowUpRight className="absolute -right-1 -bottom-1 size-2.5 bg-background" /></span></ToolButton>} />;
  return <div className="presentation-editor flex h-full min-h-0 min-w-0 flex-1 flex-col" data-document-id={doc.id} onKeyDown={event => { if (event.defaultPrevented) event.stopPropagation(); }}>
    {history && createPortal(<PresentationHistory editor={editor} />, history)}
    {header ? createPortal(<>{leading}{trailing}{controls}</>, header) : <div className="presentation-header">{!fullscreen && <PresentationHistory editor={editor} />}{leading}{!leading && <span className="min-w-0 flex-1 truncate text-sm">{doc.name}</span>}{trailing}{controls}</div>}
    <PresentationToolbar editor={editor} />
    {(error || state.error) && <p role="alert" className="px-3 py-1 text-sm text-destructive">{error ?? state.error}</p>}
    {opened && !owned && state.bytes && <p className="px-3 text-xs text-muted-foreground">Open for editing in another pane</p>}
    <div className="presentation-body"><SlideRail editor={editor} /><div className="presentation-main">
      <PresentationContextMenu editor={editor}><div ref={host} className="pptx-canvas presentation-canvas" /></PresentationContextMenu>
      <PresentationFind editor={editor} />
      <SpeakerNotes editor={editor} documentId={doc.id} />
    </div></div>
    {presenting && <PresentationShow editor={editor} close={() => setPresenting(false)} />}
  </div>;
}
