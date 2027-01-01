import type { DocumentViewerProps } from "@/lib/file-viewer";
import { preparePresentation } from "@/lib/presentation/preload";
import { openDocumentSession } from "@/lib/document-session";
import { Suspense, useEffect, useRef } from "react";
import { isNativeHost } from "@/lib/backend";
import { documentKinds } from "@/lib/document-kinds";
import { IS_IOS } from "@/lib/platform";
import { useBankGate } from "@/lib/question-bank";
import { toast } from "sonner";
import { PdfViewDestination } from "./pdf-view-destination";
import { useDocumentDestinations } from "./use-document-destinations";

export function DocumentViewer(props: DocumentViewerProps) {
  const kind = documentKinds[props.doc.kind ?? "pdf"];
  useEffect(() => {
    if (isNativeHost()) return;
    const { doc } = props;
    if (doc.kind !== "pptx" && !(doc.available && (doc.kind === "docx" || doc.kind === "markdown"))) return;
    const session = openDocumentSession(doc);
    if (doc.kind === "pptx") void preparePresentation(session, doc);
    else {
      // A mounted editor owns revision changes, conflict handling and retries.
      const { bytes, error } = session.getSnapshot();
      if (!bytes && !session.loading && !error) void session.refresh(doc);
    }
    return () => session.release();
  }, [props.doc]);
  const Viewer = kind.viewer;
  return <Suspense fallback={<p className="p-8 text-center text-sm text-muted-foreground">Loading document…</p>}>
    {kind.editable || kind.kind === "recording" ? <EditableDocumentViewer {...props} /> : <Viewer {...props} />}
  </Suspense>;
}

const showMoveError = (error: unknown) => toast.error(String(error));

function EditableDocumentViewer(props: DocumentViewerProps) {
  const root = useRef<HTMLDivElement>(null);
  const questionsEnabled = useBankGate();
  const { destinations, showOpenBeside, besideQuestions, worksheetId } = useDocumentDestinations({
    ...props, root, questionsEnabled, onError: showMoveError,
  });
  const Viewer = documentKinds[props.doc.kind].viewer;
  const controls = !IS_IOS
    ? <PdfViewDestination split menuLabel="Choose document destination" besideWorksheet={!!worksheetId} besideQuestions={besideQuestions} {...destinations} />
    : <>
        {showOpenBeside && <PdfViewDestination beside={destinations.beside ?? false} />}
        {destinations.fullscreen && <PdfViewDestination fullscreen={destinations.fullscreen} />}
      </>;
  return <div ref={root} data-document-destinations className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <Viewer {...props} trailing={<>{props.trailing}{!props.nativeTools && controls}</>} />
  </div>;
}
