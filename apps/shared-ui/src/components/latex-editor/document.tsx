import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useNavigate } from "@tanstack/react-router";
import { openDocument } from "@/lib/word-document-session";
import { renameDocument } from "@/lib/documents";
import { unpackProject } from "@/lib/latex/archive";
import { projectSaver } from "@/lib/latex/save";
import type { LatexProject } from "@/lib/latex/project";
import type { PdfViewer } from "@/components/pdf-viewer";
import type { ComponentProps, ReactNode } from "react";
import LatexEditor from ".";
export function LatexDocument({ doc, leading, trailing }: ComponentProps<typeof PdfViewer>) {
  const navigate = useNavigate();
  const [session] = useState(() => openDocument(doc));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [loaded, setLoaded] = useState<{ project: LatexProject; bytes: Uint8Array; revision: number }>();
  const [error, setError] = useState<string>();
  useEffect(() => { void session.refresh(doc); }, [session, doc]);
  useEffect(() => {
    if (!snapshot.bytes) return;
    let disposed = false;
    void unpackProject(snapshot.bytes).then(project => { if (!disposed && snapshot.bytes) setLoaded({ project, bytes: snapshot.bytes, revision: snapshot.revision }); }).catch(reason => { if (!disposed) setError(String(reason)); });
    return () => { disposed = true; };
  }, [snapshot.revision]);
  if (error) return <div role="alert">{error}</div>;
  if (!loaded) return <div role="status">{snapshot.error ?? "Opening project…"}</div>;
  return <SavedProject key={loaded.revision} {...loaded} session={session} leading={leading} trailing={trailing} name={doc.name} onRename={async name => { await renameDocument({ id: doc.id, name }); }} onClose={() => { void navigate({ to: "/files" }); }} />;
}
function SavedProject({ project, bytes, session, name, onRename, onClose, leading, trailing }: { leading?: ReactNode; trailing?: ReactNode; project: LatexProject; bytes: Uint8Array; session: ReturnType<typeof openDocument>; name: string; onRename: (name: string) => Promise<void>; onClose: () => void }) {
  const [owned, setOwned] = useState(false);
  const [imports] = useState(() => new Set<Promise<void>>());
  const [serializer] = useState(() => {
    // Lazily allocate: React StrictMode may evaluate state initializers twice.
    const initial = { files: new Map(project.files), main: project.mainFile };
    let saver: ReturnType<typeof projectSaver> | undefined;
    return { save: async () => { await Promise.all(imports); return (saver ??= projectSaver(bytes, project, initial)).save().catch(error => { saver?.dispose(); saver = undefined; throw error; }); }, dispose: () => { saver?.dispose(); saver = undefined; } };
  });
  useLayoutEffect(() => {
    const attempt = () => setOwned(session.attach(serializer.save));
    attempt(); const remove = session.subscribe(attempt);
    return () => { remove(); void session.detach(serializer.save).then(ok => { if (ok) serializer.dispose(); }); };
  }, [session, serializer]);
  const changed = useCallback(() => session.change(serializer.save), [session, serializer]);
  const trackImport = useCallback((work: Promise<void>) => { imports.add(work); session.change(serializer.save); void work.finally(() => imports.delete(work)).catch(() => {}); }, [imports, session, serializer]);
  if (!owned) return <div role="status">This project is open in another editor.</div>;
  return <LatexEditor project={project} initialName={name} leading={leading} trailing={trailing} trackImport={trackImport} onRename={onRename} onChange={changed} onClose={onClose} />;
}
