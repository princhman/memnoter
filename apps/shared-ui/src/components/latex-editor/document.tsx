import { queryClient } from "@/lib/query-client";
import { isNewLatexDocument, openedNewLatexDocument } from "@/lib/latex/new-document";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openDocument } from "@/lib/word-document-session";
import { renameDocument } from "@/lib/documents";
import { unpackProject } from "@/lib/latex/archive";
import { pendingLatexDraft, openLatexDraft, type LatexDraft } from "@/lib/latex/document-draft";
import type { PdfViewer } from "@/components/pdf-viewer";
import type { ComponentProps, ReactNode } from "react";
import LatexEditor from ".";
export function LatexDocument({ doc, leading, trailing, fullscreen }: ComponentProps<typeof PdfViewer>) {
  const navigate = useNavigate();
  const [newDocument, setNewDocument] = useState(() => isNewLatexDocument(doc.id));
  const [session] = useState(() => openDocument(doc));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [loaded, setLoaded] = useState(() => pendingLatexDraft(session));
  const [error, setError] = useState<string>();
  useEffect(() => { void session.refresh(doc); }, [session, doc]);
  useEffect(() => {
    const pending = pendingLatexDraft(session);
    if (pending) { setLoaded(pending); return; }
    if (!snapshot.bytes) return;
    let disposed = false;
    const { bytes, revision } = snapshot;
    void unpackProject(bytes).then(project => {
      if (!disposed && session.getSnapshot().revision === revision) setLoaded(openLatexDraft(session, project, bytes, revision));
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [session, snapshot.revision]);
  if (error) return <div role="alert">{error}</div>;
  // The old project must stop accepting input before asynchronous decoding starts.
  if (!loaded || loaded.revision !== snapshot.revision || snapshot.downloading || !snapshot.bytes) return <div role="status">{snapshot.error ?? "Opening project…"}</div>;
  return <SavedProject key={loaded.revision} draft={loaded} fullscreen={fullscreen} selectPlaceholder={newDocument} onOpened={() => { openedNewLatexDocument(doc.id); setNewDocument(false); }} leading={leading} trailing={trailing} name={doc.name} onRename={async name => { await renameDocument({ id: doc.id, name }); await queryClient.invalidateQueries({queryKey:["documents"]}); }} onClose={() => { void navigate({ to: "/files" }); }} />;
}
function SavedProject({ draft, name, onRename, onClose, leading, trailing, fullscreen, selectPlaceholder, onOpened }: { fullscreen?: boolean; selectPlaceholder: boolean; onOpened: () => void; leading?: ReactNode; trailing?: ReactNode; draft: LatexDraft; name: string; onRename: (name: string) => Promise<void>; onClose: () => void }) {
  const [owner] = useState(() => Symbol("latex-view"));
  const [owned, setOwned] = useState(false);
  useLayoutEffect(() => {
    const claim = () => setOwned(draft.claim(owner));
    claim(); const remove = draft.subscribe(claim);
    return () => { remove(); draft.release(owner); };
  }, [draft, owner]);
  if (!owned) return <div role="status">This project is open in another editor.</div>;
  return <LatexEditor project={draft.project} fullscreen={fullscreen} selectPlaceholder={selectPlaceholder} onOpened={onOpened} initialName={name} leading={leading} trailing={trailing} trackImport={draft.trackImport} onRename={onRename} onChange={draft.change} onClose={onClose} />;
}
