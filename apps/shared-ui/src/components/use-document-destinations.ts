import { useCallback, useEffect, useMemo, type RefObject } from "react";
import { useNavigate } from "@tanstack/react-router";
import { registerCommand } from "@/lib/commands";
import { documentKinds } from "@/lib/document-kinds";
import type { DocumentRecord } from "@/lib/documents";
import {
  openBesideQuestionsLabel, openBesideWorksheetLabel, openPdfDestination,
  pdfDestinationActions, pdfDestinationLabels, pdfDestinations, runPdfDestinationShortcut,
  type PdfDestination, type PdfDestinationHandlers, type PdfPaneOrigin,
} from "@/lib/pdf-destinations";
import { readOpenWorksheet } from "@/lib/pdf-pane";
import { IS_IOS } from "@/lib/platform";
import { acceptsPdfShortcut, formatKeys } from "@/lib/shortcuts";
import { useModulePage } from "@/lib/store";

const overlays = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="search"], [role="combobox"], [data-editor-context-menu]';
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="searchbox"]';
const editorSurfaces = '.word-editor .ProseMirror, .latex-editor .cm-content, .presentation-editor .pptx-surface__input';

export function useDocumentDestinations({
  doc, root, fullscreen = false, filesPreview = false, notePane = false,
  paneModuleId, originPane, nativeTools = false, worksheetReference = false,
  saveViewBeforeMove, onError, questionsEnabled,
}: {
  doc: DocumentRecord;
  root: RefObject<HTMLDivElement | null>;
  fullscreen?: boolean;
  filesPreview?: boolean;
  notePane?: boolean;
  paneModuleId?: string;
  originPane?: PdfPaneOrigin;
  nativeTools?: boolean;
  worksheetReference?: boolean;
  saveViewBeforeMove?: () => void;
  onError: (error: unknown) => void;
  questionsEnabled: boolean;
}) {
  const { id, moduleId } = doc;
  const kind = doc.kind ?? "pdf";
  const navigate = useNavigate();
  // iPad and iPhone keep their own buttons.
  const desktopDestinations = !IS_IOS && !nativeTools;
  const besideModule = (desktopDestinations ? paneModuleId ?? originPane?.moduleId : undefined) ?? moduleId;
  const modulePage = useModulePage(besideModule);
  const besideQuestions = desktopDestinations && questionsEnabled && !paneModuleId && (originPane?.modulePage ?? modulePage) === "questions";
  const showOpenBeside = filesPreview || (fullscreen && !!moduleId);
  const canOpenBeside = !!besideModule && !worksheetReference && (desktopDestinations ? !notePane : showOpenBeside);
  const canOpenFullscreen = !fullscreen && !nativeTools && (!IS_IOS || !worksheetReference);
  const canOpenInFiles = desktopDestinations && !filesPreview;
  const worksheetId = desktopDestinations && canOpenBeside && questionsEnabled && besideModule ? readOpenWorksheet(besideModule) : null;

  const moveTo = useCallback((destination: PdfDestination) => {
    // A move restores the saved viewport. A page request would jump to its top.
    saveViewBeforeMove?.();
    void openPdfDestination(navigate, destination, {
      id,
      moduleId: destination === "beside" ? besideModule : moduleId,
      worksheetId,
      besidePage: besideQuestions ? "questions" : "notes",
      originPane: desktopDestinations && paneModuleId ? { moduleId: paneModuleId, modulePage: notePane ? "notes" : "questions" } : undefined,
    }).catch(onError);
  }, [besideModule, besideQuestions, id, desktopDestinations, moduleId, navigate, notePane, onError, saveViewBeforeMove, paneModuleId, worksheetId]);

  const destinations = useMemo<PdfDestinationHandlers>(() => ({
    fullscreen: canOpenFullscreen ? () => moveTo("fullscreen") : undefined,
    beside: canOpenBeside ? () => moveTo("beside") : undefined,
    files: canOpenInFiles ? () => moveTo("files") : undefined,
  }), [canOpenFullscreen, canOpenBeside, canOpenInFiles, moveTo]);

  useEffect(() => {
    const besideCommand = worksheetId ? { id: "pdf.open-beside-worksheet", title: openBesideWorksheetLabel }
      : besideQuestions ? { id: "pdf.open-beside-questions", title: openBesideQuestionsLabel } : undefined;
    const keywords = [kind, "document", "reader"];
    if (kind !== "pdf") keywords.push(documentKinds[kind].label);
    const unregister = pdfDestinations.flatMap(mode => {
      const run = destinations[mode];
      if (!run) return [];
      const shortcut = pdfDestinationActions[mode];
      const documentCommand = kind === "pdf" ? undefined
        : { id: `document.open-${mode}`, title: pdfDestinationLabels[mode] };
      const customCommand = (mode === "beside" ? besideCommand : undefined) ?? documentCommand;
      const command = customCommand ? { ...customCommand, shortcut: formatKeys(shortcut.keys) } : shortcut;
      return [registerCommand({ ...command, keywords, run })];
    });
    return () => unregister.forEach(remove => remove());
  }, [besideQuestions, destinations, kind, worksheetId]);

  useEffect(() => {
    if (!Object.values(destinations).some(Boolean)) return;
    const handle = (event: KeyboardEvent) => {
      const viewer = root.current;
      const target = event.target;
      if (!viewer || !(target instanceof Element) || target.closest("[inert], [hidden]") || viewer.closest("[inert], [hidden]")) return;
      const targetViewer = target.closest("[data-document-destinations]");
      if (targetViewer && targetViewer !== viewer) return;
      // The split button handles its own portalled menu. Other overlays keep their shortcuts.
      if (target.closest(`[data-pdf-destination], ${overlays}`) || document.activeElement?.closest(overlays)) return;
      const scopes = [viewer, viewer.closest("[data-pdf-note]"),
        fullscreen ? document.getElementById("pdf-toolbar") : null,
        filesPreview ? viewer.closest("[data-files-view]") : null];
      const field = target.closest(fields);
      const editor = kind !== "pdf" && field?.matches(editorSurfaces) && viewer.contains(field);
      if (!editor && !acceptsPdfShortcut(event, scopes)) return;
      runPdfDestinationShortcut(event, destinations, () =>
        !Array.from(document.querySelectorAll(overlays)).some(element => element.getClientRects().length > 0));
    };
    document.addEventListener("keydown", handle, true);
    return () => document.removeEventListener("keydown", handle, true);
  }, [root, kind, fullscreen, filesPreview, destinations]);

  return { destinations, showOpenBeside, besideQuestions, worksheetId };
}
