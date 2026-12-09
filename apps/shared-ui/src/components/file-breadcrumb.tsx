import { FileBreadcrumbList, NoteSectionBreadcrumbs, useNoteBreadcrumb } from "./file-breadcrumb-parts";
import { MiddleTruncate } from "./middle-truncate";
import { closeOpenWorksheet, useAnyWorksheetOpen, WORKSHEET_CRUMB_SLOT } from "@/lib/pdf-pane";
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
import { cn } from "@/lib/utils";
import { useMatchRoute, useSearch } from "@tanstack/react-router";
import { isTauri } from "@/lib/backend";
import { useActiveEditor } from "@/lib/active-editor-context";
import { ReviewScopeMenu } from "./review-scope-menu";
import { ModuleSectionMenu, useModuleSectionNavigation, type ModuleSection } from "./module-section-menu";

export function FileBreadcrumb() {
  const matchRoute = useMatchRoute();
  const search = useSearch({ strict: false });
  // These pages also match the module id pattern.
  const isSettings = !!matchRoute({ to: "/settings" });
  const isQuestions = !!matchRoute({ to: "/questions" });
  const isReview = !!matchRoute({ to: "/review" });
  const isFiles = !!matchRoute({ to: "/files", fuzzy: true });
  const reader = matchRoute({ to: "/files/$documentId" });
  const { data: documents = [] } = useDocuments();
  const pdf = reader ? documents.find(doc => doc.id === reader.documentId) : undefined;
  const match = matchRoute({ to: "/$moduleId" });
  const moduleId = match && !isSettings && !isReview && !isFiles && !isQuestions ? match.moduleId : null;
  const modulePage = useModulePage(moduleId);
  const bankEnabled = useBankGate();
  const page: ModuleSection = isQuestions ? "questions" : isFiles ? "files" : isReview ? "review" : bankEnabled && modulePage === "questions" ? "questions" : "notes";
  const scopedModuleId = moduleId ?? pdf?.moduleId ?? ((isFiles || isReview || isQuestions) ? search.module : undefined);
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
        // The review page is also its section root. Keep the current session.
        document.querySelector("main.app-scroll-container")?.scrollTo(0, 0);
        break;
    }
  };

  return (
    <>
      {!desktop && <div id={WORKSHEET_CRUMB_SLOT} className="flex min-w-0 items-center empty:hidden" />}
      <div className={cn("min-w-0 overflow-hidden", worksheet && !desktop && "hidden")}>
        <Breadcrumb>
          <FileBreadcrumbList>
            {moduleId || isFiles || isReview || isQuestions ? (
              <>
                <BreadcrumbItem className="shrink-0 overflow-visible!">
                  <ReviewScopeMenu page={page} current={scopedModuleId} />
                </BreadcrumbItem>
                <BreadcrumbSeparator>/</BreadcrumbSeparator>
                <BreadcrumbItem className="shrink-0 overflow-visible!">
                  <ModuleSectionMenu
                    page={page}
                    moduleId={scopedModuleId}
                    onNotes={() => editor?.commands.showDocument()}
                    onSectionRoot={desktop ? onSectionRoot : undefined}
                  />
                </BreadcrumbItem>
                {pdf && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0"><BreadcrumbPage className="truncate whitespace-nowrap"><MiddleTruncate text={documentName(pdf.name)} /></BreadcrumbPage></BreadcrumbItem>
                </>}
              </>
            ) : (
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbPage data-tauri-drag-region="deep">{isSettings ? "Settings" : "Home"}</BreadcrumbPage>
              </BreadcrumbItem>
            )}
            <NoteSectionBreadcrumbs editor={editor} sectionPath={sectionPath} windowDragRegion />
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

