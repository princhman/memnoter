import { preloadPresentationBytes } from "@/lib/presentation/preload";
import { openWordDocument } from "@/lib/word-document-session";
import { Suspense, useEffect, useRef, type ComponentProps } from "react";
import { isNativeHost } from "@/lib/backend";
import { documentKinds } from "@/lib/document-kinds";
import { IS_MAC } from "@/lib/platform";
import { useBankGate } from "@/lib/question-bank";
import { toast } from "sonner";
import { PdfViewDestination } from "./pdf-view-destination";
import { useDocumentDestinations } from "./use-document-destinations";
import type { PdfViewer } from "./pdf-viewer";

export function DocumentViewer(props: ComponentProps<typeof PdfViewer>) {
  const kind = documentKinds[props.doc.kind ?? "pdf"];
  useEffect(() => {
    if (isNativeHost()) return;
    // Start the cold read alongside the lazy editor import. A mounted Word
    // editor owns revision changes, conflict handling and retries.
    if (props.doc.kind === "docx" && props.doc.available) {
      const session = openWordDocument(props.doc);
      if (!session.getSnapshot().bytes && !session.loading && !session.getSnapshot().error) void session.refresh(props.doc);
      return () => session.release();
    }
    if (props.doc.kind !== "pptx") return;
    const session = openWordDocument(props.doc);
    void session.refresh(props.doc).then(() => { const bytes = session.getSnapshot().bytes; if (bytes) preloadPresentationBytes(bytes); });
    return () => session.release();
  }, [props.doc]);
  if (kind.editable && kind.kind !== "latex" && isNativeHost()) return <p className="p-8 text-center text-sm text-muted-foreground">Open this document on your computer</p>;
  const Viewer = kind.viewer;
  return <Suspense fallback={<p className="p-8 text-center text-sm text-muted-foreground">Loading document…</p>}>
    {kind.kind === "pdf" ? <Viewer {...props} /> : <EditableDocumentViewer {...props} />}
  </Suspense>;
}

const showMoveError = (error: unknown) => toast.error(String(error));

function EditableDocumentViewer(props: ComponentProps<typeof PdfViewer>) {
  const root = useRef<HTMLDivElement>(null);
  const questionsEnabled = useBankGate();
  const { destinations, showOpenBeside, besideQuestions, worksheetId } = useDocumentDestinations({
    ...props, root, questionsEnabled, onError: showMoveError,
  });
  const Viewer = documentKinds[props.doc.kind].viewer;
  const controls = IS_MAC
    ? <PdfViewDestination split menuLabel="Choose document destination" besideWorksheet={!!worksheetId} besideQuestions={besideQuestions} {...destinations} />
    : <>
        {showOpenBeside && <PdfViewDestination beside={destinations.beside ?? false} />}
        {destinations.fullscreen && <PdfViewDestination fullscreen={destinations.fullscreen} />}
      </>;
  return <div ref={root} data-document-destinations className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <Viewer {...props} trailing={<>{props.trailing}{!props.nativeTools && controls}</>} />
  </div>;
}
