import { preloadPresentationBytes } from "@/lib/presentation/preload";
import { openWordDocument } from "@/lib/word-document-session";
import { Suspense, useEffect, type ComponentProps } from "react";
import { isNativeHost } from "@/lib/backend";
import { documentKinds } from "@/lib/document-kinds";
import type { PdfViewer } from "./pdf-viewer";

export function DocumentViewer(props: ComponentProps<typeof PdfViewer>) {
  const kind = documentKinds[props.doc.kind];
  useEffect(() => {
    if (props.doc.kind !== "pptx" || isNativeHost()) return;
    const session = openWordDocument(props.doc);
    void session.refresh(props.doc).then(() => { const bytes = session.getSnapshot().bytes; if (bytes) preloadPresentationBytes(bytes); });
    return () => session.release();
  }, [props.doc]);
  if (kind.editable && kind.kind !== "latex" && isNativeHost()) return <p className="p-8 text-center text-sm text-muted-foreground">Open this document on your computer</p>;
  const Viewer = kind.viewer;
  return <Suspense fallback={<p className="p-8 text-center text-sm text-muted-foreground">Loading document…</p>}><Viewer {...props} /></Suspense>;
}
