import type { NavigateFn } from "@tanstack/react-router";
import { writeFilesPreview } from "./files-preview-state";
import { openPdfPane, requestPdfPage, worksheetPdfRequest } from "./pdf-pane";
import { IS_MAC } from "./platform";
import { action, matchesShortcut } from "./shortcuts";
import { setModulePage } from "./store";

export const pdfDestinations = ["fullscreen", "beside", "files"] as const;
export type PdfDestination = typeof pdfDestinations[number];
export type PdfDestinationHandlers = Partial<Record<PdfDestination, () => void>>;

export const pdfDestinationActions = {
  fullscreen: action("pdf.open-fullscreen"),
  beside: action("pdf.open-beside"),
  files: action("pdf.open-files"),
};
export const openBesideWorksheetLabel = "Open beside worksheet";

export function runPdfDestinationShortcut(event: KeyboardEvent, handlers: PdfDestinationHandlers) {
  if (event.defaultPrevented || event.repeat || event.isComposing) return false;
  const destination = pdfDestinations.find(mode => handlers[mode] && matchesShortcut(event, pdfDestinationActions[mode].keys));
  if (!destination) return false;
  event.preventDefault();
  event.stopPropagation();
  handlers[destination]?.();
  return true;
}

export async function openPdfDestination(navigate: NavigateFn, destination: PdfDestination, { id, moduleId, page, worksheetId }: {
  id: string;
  moduleId?: string | null;
  page?: number;
  worksheetId?: string | null;
}) {
  if (destination === "fullscreen") {
    await navigate({ to: "/files/$documentId", params: { documentId: id }, search: { page } });
  } else if (destination === "beside" && moduleId) {
    if (worksheetId) {
      await navigate({ to: "/questions", search: { module: moduleId } });
      worksheetPdfRequest.setState(() => ({ moduleId, attemptId: worksheetId, documentId: id }));
      return;
    }
    if (IS_MAC) setModulePage(moduleId, "notes");
    if (page !== undefined) requestPdfPage(id, page, moduleId);
    openPdfPane(moduleId, id);
    await navigate({ to: "/$moduleId", params: { moduleId } });
  } else if (destination === "files") {
    const scope = moduleId ?? undefined;
    writeFilesPreview(scope, id);
    await navigate({ to: "/files", search: { module: scope } });
    if (page !== undefined) requestPdfPage(id, page);
  }
}
