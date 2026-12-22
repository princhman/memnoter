import { FileBreadcrumbList, NoteSectionBreadcrumbs, useNoteBreadcrumb } from "./file-breadcrumb-parts";
import { RenameDocumentDialog } from "./document-actions";
import { MiddleTruncate } from "./middle-truncate";
import { closeOpenWorksheet, useAnyWorksheetOpen, WORKSHEET_CRUMB_SLOT } from "@/lib/pdf-pane";
import { useModules } from "@/lib/modules";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { useModulePage } from "@/lib/store";
import { useBankGate } from "@/lib/question-bank";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { cardStudyTitle } from "@/lib/card-study-selection";
import { cn } from "@/lib/utils";
import { useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@/lib/backend";
import { useActiveEditor } from "@/lib/active-editor-context";
import { useState } from "react";
import type { DocumentRecord } from "@/lib/documents";
import { ModuleScopeMenu, ReviewScopeMenu } from "./review-scope-menu";
import { ModuleSectionMenu, useModuleSectionNavigation, type ModuleSection } from "./module-section-menu";

function DocumentTitle({ doc }: { doc: DocumentRecord }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="block max-w-full truncate rounded-sm text-left hover:text-foreground focus-visible:outline-hidden focus-visible:inset-ring-2 focus-visible:inset-ring-ring" aria-label="Rename document" onClick={() => setOpen(true)}><MiddleTruncate text={documentName(doc.name)} /></button>
    {open && <RenameDocumentDialog doc={doc} onClose={() => setOpen(false)} />}
  </>;
}

export function FileBreadcrumb() {
  const matchRoute = useMatchRoute();
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  // These pages also match the module id pattern.
  const isSettings = !!matchRoute({ to: "/settings" });
  const isQuestions = !!matchRoute({ to: "/questions" });
  const isReview = !!matchRoute({ to: "/review" });
  const studyTitle = isReview ? cardStudyTitle(search.cardStudy) : undefined;
  const isCards = !!matchRoute({ to: "/cards" });
  const isStatistics = !!matchRoute({ to: "/statistics" });
  const isFiles = !!matchRoute({ to: "/files", fuzzy: true });
  const reader = matchRoute({ to: "/files/$documentId" });
  const { data: documents = [] } = useDocuments();
  const pdf = reader ? documents.find(doc => doc.id === reader.documentId) : undefined;
  const match = matchRoute({ to: "/$moduleId" });
  const moduleId = match && !isSettings && !isReview && !isCards && !isStatistics && !isFiles && !isQuestions ? match.moduleId : null;
  const modulePage = useModulePage(moduleId);
  const { data: modules } = useModules();
  const bankEnabled = useBankGate();
  const page: ModuleSection = isQuestions ? "questions" : isFiles ? "files" : isReview || isStatistics ? "review" : isCards ? "cards" : bankEnabled && modulePage === "questions" ? "questions" : "notes";
  const scopedModuleId = moduleId ?? pdf?.moduleId ?? ((isFiles || isReview || isCards || isStatistics || isQuestions) ? search.module : undefined);
  const { activeEditor } = useActiveEditor();
  const desktop = isTauri();
  const worksheet = useAnyWorksheetOpen() !== null && page === "questions";
  const navigateSection = useModuleSectionNavigation();
  const editor =
    moduleId && page === "notes" && activeEditor?.moduleId === moduleId ? activeEditor.editor : null;

  const { sectionPath, onWholeNote } = useNoteBreadcrumb(editor);
  const onSectionRoot = () => {
    switch (page) {
      case "notes":
        onWholeNote();
        break;
      case "files":
        if (reader) void navigateSection("files", scopedModuleId);
        break;
      case "questions":
        if (worksheet) closeOpenWorksheet(scopedModuleId);
        if (isQuestions && (search.question || search.worksheet)) {
          void navigateSection("questions", scopedModuleId, { sharedQuestions: true });
        }
        break;
      case "review":
        if (isStatistics) { void navigateSection("review", scopedModuleId); break; }
        // The review page is also its section root. Keep the current session.
        document.querySelector("main.app-scroll-container")?.scrollTo(0, 0);
        break;
    }
  };

  return (
    <>
      {!desktop && <div id={WORKSHEET_CRUMB_SLOT} className="flex min-w-0 items-center empty:hidden" />}
      <div className={cn("w-full min-w-0 overflow-hidden", desktop && "-ml-1.5 pl-1.5", worksheet && !desktop && "hidden")}>
        <Breadcrumb className="@container/path">
          <FileBreadcrumbList>
            {moduleId || isFiles || isReview || isCards || isStatistics || isQuestions ? (
              <>
                <BreadcrumbItem className="overflow-visible!">
                  {isStatistics
                    ? <ModuleScopeMenu page="statistics" selected={scopedModuleId}
                        onSelect={module => void navigate({ to: "/statistics", search: previous => ({ ...previous, module }), state: true, replace: true, resetScroll: false })} />
                    : <ReviewScopeMenu page={page} current={scopedModuleId} />}
                </BreadcrumbItem>
                <BreadcrumbSeparator>/</BreadcrumbSeparator>
                {/* Keep the section controls padded without adding to either separator gap. */}
                <BreadcrumbItem className="-ml-[7px] shrink-0 overflow-visible! has-[+[data-slot=breadcrumb-separator]]:-mr-[7px]">
                  <ModuleSectionMenu
                    page={page}
                    moduleId={scopedModuleId}
                    onNotes={() => editor?.commands.showDocument()}
                    onReview={isStatistics ? () => void navigateSection("review", scopedModuleId) : undefined}
                    onSectionRoot={desktop && !isCards ? onSectionRoot : undefined}
                  />
                </BreadcrumbItem>
                {isStatistics && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="shrink-0">
                    <BreadcrumbPage data-tauri-drag-region="deep">Statistics</BreadcrumbPage>
                  </BreadcrumbItem>
                </>}
                {studyTitle && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage className="min-w-0"><MiddleTruncate text={studyTitle} /></BreadcrumbPage>
                  </BreadcrumbItem>
                </>}
                {pdf && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage aria-disabled={undefined} role={undefined} className="truncate whitespace-nowrap">
                      <DocumentTitle key={pdf.id} doc={pdf} />
                    </BreadcrumbPage>
                  </BreadcrumbItem>
                </>}
              </>
            ) : (
              <>
                {!isSettings && <>
                  <BreadcrumbItem className="min-w-0 overflow-visible!">
                    <ModuleScopeMenu page="home" selected={search.module}
                      onSelect={module => void navigate({ to: "/", search: { module }, replace: true, resetScroll: false })} />
                  </BreadcrumbItem>
                  <BreadcrumbSeparator>/</BreadcrumbSeparator>
                </>}
                <BreadcrumbItem className="shrink-0">
                  <BreadcrumbPage data-tauri-drag-region="deep">{isSettings ? "Settings" : "Home"}</BreadcrumbPage>
                </BreadcrumbItem>
              </>
            )}
            <NoteSectionBreadcrumbs editor={editor} sectionPath={sectionPath} moduleName={modules?.find(item => item.id === moduleId)?.name} windowDragRegion />
            {desktop && <>
              {worksheet && <BreadcrumbSeparator>›</BreadcrumbSeparator>}
              <BreadcrumbItem className={cn(!worksheet && "hidden")}>
                {/* The Questions label performs the back action on desktop. */}
                <div id={WORKSHEET_CRUMB_SLOT} className="[&_button]:hidden" />
              </BreadcrumbItem>
            </>}
          </FileBreadcrumbList>
        </Breadcrumb>
      </div>
    </>
  );
}

