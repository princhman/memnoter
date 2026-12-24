import { createFileRoute } from "@tanstack/react-router";
import type { PdfPaneOrigin } from "@/lib/pdf-destinations";
import { useDocuments } from "@/lib/use-documents";
import { useUnfiledRecording } from "@/lib/lecture";
import { DocumentViewer } from "@/components/document-viewer";
import { FileWithSide } from "@/components/file-side";
export const Route = createFileRoute("/files/$documentId")({
  validateSearch: (search: Record<string, unknown>): { page?: number; originPane?: PdfPaneOrigin } => {
    const value = typeof search.page === "string" && /^\d+$/.test(search.page) ? Number(search.page) : search.page;
    const origin = search.originPane as Partial<PdfPaneOrigin> | undefined;
    return {
      page: typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined,
      originPane: typeof origin?.moduleId === "string" && origin.moduleId && (origin.modulePage === "notes" || origin.modulePage === "questions")
        ? { moduleId: origin.moduleId, modulePage: origin.modulePage } : undefined,
    };
  },
  component: Reader,
});
function Reader() {
  const { documentId } = Route.useParams();
  const { page, originPane } = Route.useSearch();
  const { data: docs, error } = useDocuments();
  const unfiled = useUnfiledRecording(documentId, docs);
  const doc = docs?.find(doc => doc.id === documentId) ?? unfiled;
  return doc ? <FileWithSide key={doc.id} doc={doc}>{quoteInNote =>
    <DocumentViewer key={`${doc.id}:${page ?? "saved"}`} doc={doc} fullscreen quoteInNote={quoteInNote} initialPage={page} originPane={originPane} />}
  </FileWithSide> : <p className="p-8 text-center text-sm text-muted-foreground">{error?.message ?? (docs ? "Document not found" : "Loading document…")}</p>;
}
