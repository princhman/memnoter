import { lazy, Suspense, type ComponentProps } from "react";
import { isNativeHost } from "@/lib/backend";
import { PdfViewer } from "./pdf-viewer";

const WordEditor = lazy(() => import("@/components/word-editor").then(module => ({ default: module.WordEditor })));
export function DocumentViewer(props: ComponentProps<typeof PdfViewer>) {
  if (props.doc.kind !== "docx") return <PdfViewer {...props} />;
  if (isNativeHost()) return <p className="p-8 text-center text-sm text-muted-foreground">Open this document on your computer</p>;
  return <Suspense fallback={<p className="p-8 text-center text-sm text-muted-foreground">Loading document…</p>}><WordEditor doc={props.doc} fullscreen={props.fullscreen} leading={props.leading} trailing={props.trailing} /></Suspense>;
}
