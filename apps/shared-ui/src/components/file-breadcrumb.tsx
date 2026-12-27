import { useSelector } from "@tanstack/react-store";
import { inReviewSession } from "@/lib/review-resume";
import { reviewActionsStore } from "@/lib/review-actions";
import { FileBreadcrumbList, NoteSectionBreadcrumbs, useNoteBreadcrumb } from "./file-breadcrumb-parts";
import { RenameDocumentDialog } from "./document-actions";
import { MiddleTruncate } from "./middle-truncate";
import { closeOpenWorksheet, setWorksheetCrumbSlot, useAnyWorksheetOpen, WORKSHEET_CRUMB_SLOT } from "@/lib/pdf-pane";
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
import { useMatchRoute, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { isTauri } from "@/lib/backend";
import { useActiveEditor } from "@/lib/active-editor-context";
import { useState } from "react";
import { useBackToReview } from "@/hooks/use-statistics";
import type { DocumentRecord } from "@/lib/documents";
import { ModuleScopeMenu, ReviewScopeMenu } from "./review-scope-menu";
import { ModuleSectionMenu, useModuleSectionNavigation } from "./module-section-menu";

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
  const session = isReview && inReviewSession(search);
  const home = useRouterState({ select: state => state.location.state.reviewHome });
  const liveSection = useSelector(reviewActionsStore, state => state?.sectionTitle);
  const isCards = !!matchRoute({ to: "/cards" });
  const isStatistics = !!matchRoute({ to: "/statistics" });

  const isFiles = !!matchRoute({ to: "/files", fuzzy: true });
  const isTodo = !!matchRoute({ to: "/todo" });
  const reader = matchRoute({ to: "/files/$documentId" });
  const { data: documents = [] } = useDocuments();
  const pdf = reader ? documents.find(doc => doc.id === reader.documentId) : undefined;
  const match = matchRoute({ to: "/$moduleId" });
  const sharedSection = isFiles || isQuestions || isReview || isCards || isStatistics || isTodo;
  const moduleId = match && !isSettings && !sharedSection ? match.moduleId : null;
  const modulePage = useModulePage(moduleId);
  const { data: modules } = useModules();
  const studyTitle = session ? (
    search.cardStudy ? cardStudyTitle(search.cardStudy) ?? "Selected cards" :
    search.section ? liveSection ?? search.section[search.section.length - 1]
      : search.part ? modules?.find(module => module.id === search.module)?.name || "Untitled module" : "Today"
  ) : undefined;
  const todoSubview = isTodo && (search as { view?: string }).view === "today" ? "Today" : undefined;
  const reviewSubview = isCards ? "Cards" : isStatistics ? "Statistics" : studyTitle;
  const bankEnabled = useBankGate();
  const page = isQuestions ? "questions" : isFiles ? "files" : isReview || reviewSubview ? "review" : isTodo ? "todo" : bankEnabled && modulePage === "questions" ? "questions" : "notes";
  const scopedModuleId = moduleId ?? pdf?.moduleId ?? (session && home ? home.module : sharedSection ? search.module : undefined);
  const { activeEditor } = useActiveEditor();
  const desktop = isTauri();
  const worksheet = useAnyWorksheetOpen() !== null && page === "questions";
  const navigateSection = useModuleSectionNavigation();
  const backToReview = useBackToReview();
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
      case "todo":
      case "review":
        if (todoSubview) { void navigate({ to: "/todo", search: scopedModuleId ? { module: scopedModuleId } : {} }); break; }
        if (reviewSubview) { backToReview(); break; }
        document.querySelector("main.app-scroll-container")?.scrollTo(0, 0);
        break;
    }
  };

  return (
    <>
      {!desktop && <div id={WORKSHEET_CRUMB_SLOT} ref={setWorksheetCrumbSlot} className="flex min-w-0 items-center empty:hidden" />}
      <div className={cn("w-full min-w-0 overflow-hidden", desktop && "-ml-1.5 pl-1.5", worksheet && !desktop && "hidden")}>
        <Breadcrumb className="@container/path">
          <FileBreadcrumbList>
            {moduleId || sharedSection ? (
              <>
                <BreadcrumbItem className="overflow-visible!">
                  {isStatistics
                    ? <ModuleScopeMenu page="statistics" selected={scopedModuleId}
                        onSelect={module => void navigate({ to: "/statistics", search: previous => ({ ...previous, module }), state: true, replace: true, resetScroll: false })} />
                    : <ReviewScopeMenu page={isCards ? "cards" : page} current={scopedModuleId} />}
                </BreadcrumbItem>
                <BreadcrumbSeparator>/</BreadcrumbSeparator>
                {/* Keep the section controls padded without adding to either separator gap. */}
                <BreadcrumbItem className="-ml-[7px] shrink-0 overflow-visible! has-[+[data-slot=breadcrumb-separator]]:-mr-[7px]">
                  <ModuleSectionMenu
                    page={page}
                    moduleId={scopedModuleId}
                    onNotes={() => editor?.commands.showDocument()}
                    onReview={reviewSubview ? backToReview : undefined}
                    onSectionRoot={desktop || reviewSubview || todoSubview ? onSectionRoot : undefined}
                  />
                </BreadcrumbItem>
                {reviewSubview && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage className="min-w-0" data-tauri-drag-region="deep"><MiddleTruncate text={reviewSubview} /></BreadcrumbPage>
                  </BreadcrumbItem>
                </>}
                {todoSubview && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage className="min-w-0" data-tauri-drag-region="deep">{todoSubview}</BreadcrumbPage>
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
            ) : isSettings && (
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbPage data-tauri-drag-region="deep">Settings</BreadcrumbPage>
              </BreadcrumbItem>
            )}
            <NoteSectionBreadcrumbs editor={editor} sectionPath={sectionPath} moduleName={modules?.find(item => item.id === moduleId)?.name} windowDragRegion />
            {desktop && <>
              {worksheet && <BreadcrumbSeparator>›</BreadcrumbSeparator>}
              <BreadcrumbItem className={cn(!worksheet && "hidden")}>
                {/* The Questions label performs the back action on desktop. */}
                <div id={WORKSHEET_CRUMB_SLOT} ref={setWorksheetCrumbSlot} className="[&_button]:hidden" />
              </BreadcrumbItem>
            </>}
          </FileBreadcrumbList>
        </Breadcrumb>
      </div>
    </>
  );
}

