import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { DocxEditor, loadFolioMessages, type DocxEditorRef } from "@stll/folio-react";
import { IntlProvider } from "use-intl";
import { type DocumentRecord } from "@/lib/documents";
import { openWordDocument } from "@/lib/word-document-session";
import { watchWriteAdmission } from "@/lib/write-lifecycle";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import "@stll/folio-react/editor.css";
import "@stll/folio-react/standalone.css";
import "./word-editor.css";
const messages = await loadFolioMessages("en");

export function WordEditor({ doc, fullscreen, leading, trailing }: { doc: DocumentRecord; fullscreen?: boolean; leading?: ReactNode; trailing?: ReactNode }) {
  const session = useMemo(() => openWordDocument(doc), [doc.id]);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const editor = useRef<DocxEditorRef>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => watchWriteAdmission(setBlocked), []);
  useEffect(() => { void session.refresh(doc); if (!doc.available) requestSyncedFile(doc.contentId); }, [session, doc]);
  useEffect(() => {
    const hide = () => { if (document.hidden) void session.flush(true); };
    document.addEventListener("visibilitychange", hide);
    return () => { document.removeEventListener("visibilitychange", hide); void session.detach(); };
  }, [session]);
  return <IntlProvider locale="en" messages={messages}><div className={`word-editor flex min-h-0 min-w-0 flex-1 flex-col ${fullscreen ? "h-full" : ""}`}>
    <div className="flex shrink-0 items-center gap-2 px-2 py-1">{leading}<span className="min-w-0 flex-1 truncate text-sm">{doc.name}</span>{state.downloading && <span className="text-xs text-muted-foreground">Downloading</span>}{state.pending && <span className="text-xs text-muted-foreground">{state.error ? "Not saved" : "Saving…"}</span>}{trailing}</div>
    {state.error && <button className="text-sm text-destructive" onClick={() => { void session.flush(true); void session.refresh(doc); }}>{state.error} Retry</button>}
    {state.bytes && <DocxEditor key={`${doc.id}-${state.revision}`} ref={editor} accessibleName={doc.name} documentBuffer={state.bytes} showToolbar={false} showZoomControl={false} showPrintButton={false} showReviewControls={false} initialZoom="fit-width" keyboardShortcuts="editor" readOnly={blocked || state.downloading} onEditorViewReady={view => { if (view) session.attach(() => editor.current?.save() ?? Promise.resolve(null)); }} onCanonicalHistory={() => session.change()} onCommentsChange={() => { if (editor.current?.hasPendingChanges()) session.change(); }} />}
  </div></IntlProvider>;
}
export default WordEditor;
