import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { parsePdfSource, type PdfSource } from "@/lib/pdf-quote";
import { listDocuments } from "@/lib/documents";
import { openPdfPane, requestPdfPage } from "@/lib/pdf-pane";
import { openPdfDestination, pdfDestinationActions, pdfDestinations, runPdfDestinationShortcut, type PdfDestination } from "@/lib/pdf-destinations";
import { IS_IOS } from "@/lib/platform";
import { formatKeys } from "@/lib/shortcuts";
import { documentsKey } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "./ui/context-menu";
import { Kbd } from "./ui/kbd";

const destinationLabels: Record<PdfDestination, string> = {
  fullscreen: "Open full screen",
  beside: "Open beside note",
  files: "Open in Files",
};

export function PdfSourceCaption({ value }: { value: unknown }) {
  const source = parsePdfSource(value);
  // Native editor hosts do not mount the desktop router.
  const router: ReturnType<typeof useRouter> | undefined = useRouter({ warn: false });
  if (!source) return null;
  if (!IS_IOS && router) return <DesktopPdfSourceCaption source={source} router={router} />;
  return <PdfSourceLink source={source} router={router} />;
}

function DesktopPdfSourceCaption({ source, router }: { source: PdfSource; router: ReturnType<typeof useRouter> }) {
  // The desktop document catalog already invalidates this query when files change.
  const { data: documents } = useQuery({ queryKey: documentsKey, queryFn: () => listDocuments(), staleTime: Infinity });
  const doc = documents?.find(doc => doc.id === source.documentId);
  const [error, setError] = useState("");
  if (!doc) return <PdfSourceLink source={source} router={router} />;
  const sameModule = router.state.matches.some(match => "moduleId" in match.params && match.params.moduleId === doc.moduleId);
  const open = (destination: PdfDestination) => () => {
    setError("");
    void openPdfDestination(router.navigate, destination, { ...doc, page: source.page })
      .catch(() => setError("Could not open source PDF. Try again."));
  };
  const handlers: Partial<Record<PdfDestination, () => void>> = {
    fullscreen: open("fullscreen"), beside: doc.moduleId ? open("beside") : undefined, files: open("files"),
  };
  // The caption is a plain link: click opens the usual place, right-click lists the rest.
  const primary = sameModule && handlers.beside ? "beside" : "fullscreen";
  return <span className="block py-1 text-xs text-muted-foreground" contentEditable={false}>
    <ContextMenu>
      <ContextMenuTrigger render={<button type="button" data-pdf-destination title={destinationLabels[primary]}
        className="text-left select-text underline-offset-2 hover:text-foreground hover:underline focus-visible:underline focus-visible:outline-none"
        onClick={handlers[primary]}
        onKeyDown={event => { runPdfDestinationShortcut(event.nativeEvent, handlers); }} />}>
        {sourceLabel(source)}
      </ContextMenuTrigger>
      {/* Refocusing the note would scroll it to its caret, away from the caption. */}
      <ContextMenuContent finalFocus={false}>
        {pdfDestinations.filter(mode => handlers[mode]).map(mode => <ContextMenuItem key={mode} onClick={handlers[mode]}>
          {destinationLabels[mode]}
          <Kbd className="ml-auto pl-4">{formatKeys(pdfDestinationActions[mode].keys)}</Kbd>
        </ContextMenuItem>)}
      </ContextMenuContent>
    </ContextMenu>
    {error && <span role="status" className="ml-2">{error}</span>}
  </span>;
}

function sourceLabel(source: PdfSource) {
  const name = documentName(source.name.split(/[\\/]/).pop()?.trim() || "PDF");
  return `${name}, page ${source.page}`;
}

function PdfSourceLink({ source, router }: { source: PdfSource; router?: ReturnType<typeof useRouter> }) {
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const request = useRef(0);
  useEffect(() => {
    setError("");
    setOpening(false);
    return () => { request.current++; };
  }, [source.documentId, source.page]);
  const open = async () => {
    const token = ++request.current;
    setError("");
    if (!router) {
      setError("Source links are available in the desktop app. Your saved quote is still available here.");
      return;
    }
    const location = router.state.location;
    setOpening(true);
    try {
      const docs = await listDocuments();
      if (request.current !== token || router.state.location !== location) return;
      const doc = docs.find(doc => doc.id === source.documentId);
      if (!doc) { setError("Source PDF is no longer available. Your saved quote is still available."); return; }
      const sameModule = router.state.matches.some(match => "moduleId" in match.params && match.params.moduleId === doc.moduleId);
      if (sameModule && doc.moduleId) {
        requestPdfPage(doc.id, source.page);
        openPdfPane(doc.moduleId, doc.id);
      } else {
        await router.navigate({ to: "/files/$documentId", params: { documentId: doc.id }, search: { page: source.page } });
        // A reader may already have this URL while scrolled to another page.
        if (request.current === token && router.state.location.search.page === source.page &&
          router.state.matches.some(match => "documentId" in match.params && match.params.documentId === doc.id)) {
          requestPdfPage(doc.id, source.page);
        }
      }
    } catch {
      if (request.current === token && router.state.location === location) setError("Could not open source PDF. Try again.");
    } finally {
      if (request.current === token) setOpening(false);
    }
  };
  return <span className="block py-1 text-xs text-muted-foreground" contentEditable={false}>
    <button type="button" data-pdf-destination disabled={opening} className="text-left underline underline-offset-2 hover:text-foreground disabled:opacity-50" onClick={() => void open()}>{sourceLabel(source)}</button>
    {error && <span role="status" className="ml-2">{error}</span>}
  </span>;
}
