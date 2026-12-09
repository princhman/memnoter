import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DocxEditor, loadFolioMessages, type DocxEditorProps, type EditorMode, type DocxEditorRef } from "@stll/folio-react";
import { IntlProvider } from "use-intl";
import { type DocumentRecord } from "@/lib/documents";
import { openWordDocument } from "@/lib/word-document-session";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import "@stll/folio-react/editor.css";
import "@stll/folio-react/standalone.css";
import "./word-editor.css";
import { createPortal } from "react-dom";
import { useNavigate } from "@tanstack/react-router";
import { PanelRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { openPdfPane } from "@/lib/pdf-pane";
import { WordToolbar } from "./toolbar";
const messages = await loadFolioMessages("en");

export function WordEditor({ doc, fullscreen, leading, trailing }: { doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode }) {
  const navigate = useNavigate();
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (fullscreen) setHeader(document.getElementById("pdf-toolbar")); }, [fullscreen]);
  const session = useMemo(() => openWordDocument(doc), [doc.id]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const editor = useRef<DocxEditorRef>(null);
  const scroll = useRef(0);
  const buffer = useMemo(() => state.bytes, [session, state.revision]);
  const attach = useCallback((instance: DocxEditorRef | null) => {
    if (instance) { editor.current = instance; session.attach(instance.save); }
    else { void session.detach(); editor.current = null; }
  }, [session]);
  const changed = useCallback(() => { const instance = editor.current; if (instance) session.attach(instance.save); session.change(); }, [session]);
  const [selection, setSelection] = useState<Parameters<NonNullable<DocxEditorProps["onSelectionChange"]>>[0]>(null);
  const [mode, setMode] = useState<EditorMode>("editing");
  const [comments, setComments] = useState(false);
  const [outline, setOutline] = useState(false);
  const [ruler, setRuler] = useState(false);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => watchWriteAdmission(setBlocked), []);
  useEffect(() => { void session.refresh(doc); if (!doc.available) requestSyncedFile(doc.contentId); }, [session, doc]);
  useEffect(() => {
    const hide = () => { if (document.hidden) void session.flush(true); };
    document.addEventListener("visibilitychange", hide);
    return () => { document.removeEventListener("visibilitychange", hide); void session.detach(); };
  }, [session]);
  const tools = <>{leading}{state.downloading && <span className="text-xs text-muted-foreground">Downloading</span>}{state.pending && <span className="text-xs text-muted-foreground">{state.error ? "Not saved" : "Saving…"}</span>}{fullscreen && <ToolButton label="Open beside note" onClick={() => { openPdfPane(doc.moduleId, doc.id); void navigate({ to: "/$moduleId", params: { moduleId: doc.moduleId } }); }}><PanelRight /></ToolButton>}{trailing}</>;
  return <IntlProvider locale="en" messages={messages}><div className={`word-editor flex min-h-0 min-w-0 flex-1 flex-col ${fullscreen ? "h-full" : ""}`}>
    {fullscreen && header ? createPortal(tools, header) : <div className="flex shrink-0 items-center gap-2 px-2 py-1"><span className="min-w-0 flex-1 truncate text-sm">{doc.name}</span>{tools}</div>}
    {state.error && <button className="text-sm text-destructive" onClick={() => { void session.flush(true); void session.refresh(doc); }}>{state.error} Retry</button>}
    {state.bytes && <WordToolbar editor={editor} selection={selection} mode={mode} setMode={setMode} disabled={blocked || state.downloading} outline={outline} setOutline={setOutline} ruler={ruler} setRuler={setRuler} comments={comments} setComments={setComments} />}
    <div className="flex min-h-0 min-w-0 flex-1">{state.bytes && <DocxEditor key={`${doc.id}-${state.revision}`} ref={attach} accessibleName={doc.name} documentBuffer={buffer} initialScrollTop={scroll.current} onScrollTopChange={value => { scroll.current = value; }} mode={mode} onModeChange={setMode} showOutline={outline} showRuler={ruler} onSelectionChange={setSelection} showToolbar={false} showZoomControl={false} showPrintButton={false} autoOpenReviewSidebar={false} showReviewControls={false} initialZoom="fit-width" keyboardShortcuts="editor" readOnly={blocked || state.downloading} onEditorViewReady={view => { if (view && !view.state.doc.textContent.trim() && view.state.doc.childCount === 1) requestAnimationFrame(() => editor.current?.focus()); }} onCanonicalHistory={changed} onCommentsChange={() => { if (editor.current?.hasPendingChanges()) changed(); }} />}
    {comments && <aside aria-label="Comments and changes" className="w-64 shrink-0 overflow-auto bg-background p-3 text-sm">{editor.current?.getEditor()?.getCanonicalComments()?.filter(comment => !comment.done).map(comment => <div className="mb-4" key={comment.id}><p className="font-medium">{comment.author}</p><p>{wordText(comment.content)}</p><Button variant="ghost" size="sm" onClick={() => { editor.current?.getEditor()?.applyCanonicalComment({ type: "resolve", id: comment.id, status: "resolved" }); changed(); }}>Resolve</Button></div>)}{editor.current?.getTrackedChanges().map(change => <div className="mb-4" key={change.id}><p>{change.author}</p><p>{change.type}: {change.text}</p><div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => { editor.current?.acceptAIEditOperation(change.id); changed(); }}>Accept</Button><Button size="sm" variant="ghost" onClick={() => { editor.current?.rejectAIEditOperation(change.id); changed(); }}>Reject</Button></div></div>)}</aside>}</div>
  </div></IntlProvider>;
}
export default WordEditor;

function wordText(value: unknown): string {
  if (Array.isArray(value)) return value.map(wordText).join("");
  if (typeof value !== "object" || value === null) return "";
  if ("text" in value && typeof value.text === "string") return value.text;
  if ("content" in value) return wordText(value.content);
  return "";
}
