import { MiddleTruncate } from "./middle-truncate";
import { HeadingTitle } from "./table-of-contents";
import type { Node as PMNode } from "@tiptap/pm/model";
import { closeOpenWorksheet, useAnyWorksheetOpen, WORKSHEET_CRUMB_SLOT } from "@/lib/pdf-pane";
import { useDocuments } from "@/lib/use-documents";
import { documentName } from "@/lib/pdf-state";
import { useModulePage } from "@/lib/store";
import { useBankGate } from "@/lib/question-bank";
import { IconTooltip } from "@/components/icon-tooltip";
import {
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { cn } from "@/lib/utils";
import { useSidebar } from "./ui/sidebar";
import { useMatchRoute, useSearch } from "@tanstack/react-router";
import { useEditorState } from "@tiptap/react";
import { headingNumberingKey, headingNumbers } from "@/lib/heading-numbering";
import { getFocusedSectionPath, showWholeNote } from "@/lib/section-focus";
import { isTauri } from "@/lib/backend";
import { useActiveEditor } from "@/lib/active-editor-context";
import { Fragment } from "react";
import { ReviewScopeMenu } from "./review-scope-menu";
import { ModuleSectionMenu, useModuleSectionNavigation, type ModuleSection } from "./module-section-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu";
import { Button } from "./ui/button";

// Clears the window controls and toolbar, whose width the root layout sets.
const TOOLBAR_OFFSET = "w-[calc(var(--toolbar-width,10.75rem)+0.75rem)]";

const sectionNumbers = new WeakMap<PMNode, Map<number, string>>();

function SectionTitle({ title, node, number }: { title: string; node: PMNode | null; number?: string }) {
  const prefix = number ? `${number}\u00a0` : "";
  if (node?.children.some(child => child.type.name === "inlineMath")) {
    return <span className="block min-w-0 truncate [&_.katex]:text-[1em]" title={prefix + title}>{prefix}<HeadingTitle node={node} /></span>;
  }
  return <MiddleTruncate text={prefix + title} />;
}

export function FileBreadcrumb() {
  const { state } = useSidebar();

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

  const sectionPath =
    useEditorState({
      editor,
      // TipTap's snapshot can retain the previous editor until a transaction.
      // Read heading crumbs from the editor selected by the current route.
      selector: () => {
        if (!editor) return [];
        const path = getFocusedSectionPath(editor);
        const { state } = editor;
        let numbers: Map<number, string> | undefined;
        if (path.length && headingNumberingKey.getState(state)) {
          numbers = sectionNumbers.get(state.doc);
          if (!numbers) {
            numbers = headingNumbers(state.doc);
            sectionNumbers.set(state.doc, numbers);
          }
        }
        return path.map(crumb => ({
          ...crumb,
          node: state.doc.nodeAt(crumb.pos),
          number: numbers?.get(crumb.pos),
        }));
      },
      equalityFn: (previous, next) => {
        if (previous === next) return true;
        if (!previous || !next) return false;
        return (
          previous.length === next.length &&
          previous.every(
            (crumb, index) =>
              crumb.pos === next[index].pos &&
              crumb.node === next[index].node &&
              crumb.number === next[index].number,
          )
        );
      },
    }) ?? [];

  const hiddenSections = sectionPath.slice(0, -2);
  const visibleSections = sectionPath.slice(-2);
  const focusedSection = sectionPath[sectionPath.length - 1];
  const onWholeNote = () => {
    if (!editor || !focusedSection) return;
    const heading = editor.view.nodeDOM(focusedSection.pos);
    if (heading instanceof HTMLElement) showWholeNote(editor, heading);
    else editor.commands.showDocument();
  };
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
      <div
        // Keep the offset in layout, alongside the sidebar gap. A separate
        // translate can advance ahead of layout and briefly reverse the motion.
        // Only shown from md up, like the sidebar gap, so it only eases on
        // sidebar toggles and swaps instantly when crossing the breakpoint.
        className={cn(
          "hidden shrink-0 transition-[width] duration-(--sidebar-motion-duration) ease-(--sidebar-motion-ease) motion-reduce:transition-none md:block",
          state === "collapsed" ? TOOLBAR_OFFSET : "w-2",
        )}
      />
      {/* Below md the sidebar is a sheet, so always clear the window controls. */}
      <div className={cn("shrink-0 md:hidden", TOOLBAR_OFFSET)} />
      {!desktop && <div id={WORKSHEET_CRUMB_SLOT} className="flex min-w-0 items-center empty:hidden" />}
      <div className={cn("min-w-0 overflow-hidden", worksheet && !desktop && "hidden")}>
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap whitespace-nowrap [&>[data-slot=breadcrumb-item]]:min-w-0 [&>[data-slot=breadcrumb-item]]:overflow-hidden [&>[data-slot=breadcrumb-item]>*]:block [&>[data-slot=breadcrumb-item]>*]:overflow-hidden [&>[data-slot=breadcrumb-item]>*]:min-w-0 [&>[data-slot=breadcrumb-item]>*]:max-w-full [&>[data-slot=breadcrumb-separator]]:shrink-0">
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
            {hiddenSections.length > 0 && (
              <>
                <BreadcrumbSeparator>›</BreadcrumbSeparator>
                <BreadcrumbItem className="shrink-0 overflow-visible!">
                  <DropdownMenu>
                    <IconTooltip label="Show parent sections">
                      <DropdownMenuTrigger
                        render={
                          <Button
                            size="xs"
                            variant="ghost"
                            className="inline-flex! px-1.5 aria-expanded:bg-transparent aria-expanded:hover:bg-(--ghost-hover)"
                            aria-label="Show parent sections"
                          >
                            <BreadcrumbEllipsis className="size-4" />
                          </Button>
                        }
                      />
                    </IconTooltip>
                    <DropdownMenuContent align="start">
                      {hiddenSections.map(crumb => (
                        <DropdownMenuItem
                          key={crumb.pos}
                          onClick={() => editor?.commands.showSection(crumb.pos)}
                        >
                          <SectionTitle {...crumb} />
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </BreadcrumbItem>
              </>
            )}
            {visibleSections.map((crumb, index) => (
              <Fragment key={crumb.pos}>
                <BreadcrumbSeparator>{index === 0 && hiddenSections.length === 0 ? "›" : "/"}</BreadcrumbSeparator>
                <BreadcrumbItem>
                  {crumb === focusedSection ? (
                    <BreadcrumbPage data-tauri-drag-region="deep"><SectionTitle {...crumb} /></BreadcrumbPage>
                  ) : (
                    <BreadcrumbLink
                      render={
                        <button type="button" onClick={() => editor?.commands.showSection(crumb.pos)}>
                          <SectionTitle {...crumb} />
                        </button>
                      }
                    />
                  )}
                </BreadcrumbItem>
              </Fragment>
            ))}
            {desktop && <>
              {worksheet && <BreadcrumbSeparator>›</BreadcrumbSeparator>}
              <BreadcrumbItem className={cn(!worksheet && "hidden")}>
                {/* The Questions label performs the back action on desktop. */}
                <div id={WORKSHEET_CRUMB_SLOT} className="[&_button]:hidden" />
              </BreadcrumbItem>
            </>}
          </BreadcrumbList>
        </Breadcrumb>
      </div>
    </>
  );
}

