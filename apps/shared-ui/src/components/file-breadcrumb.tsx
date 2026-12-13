import { FileBreadcrumbList, NoteSectionBreadcrumbs, useNoteBreadcrumb } from "./file-breadcrumb-parts";
import { documentKinds, documentDownloadName } from "@/lib/document-kinds";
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
import { useMatchRoute, useNavigate, useSearch } from "@tanstack/react-router";
import { isTauri } from "@/lib/backend";
import { useActiveEditor } from "@/lib/active-editor-context";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { renameDocument, type DocumentRecord } from "@/lib/documents";
import { documentsKey } from "@/lib/use-documents";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose } from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Button } from "./ui/button";
import { ModuleScopeMenu, ReviewScopeMenu } from "./review-scope-menu";
import { ModuleSectionMenu, useModuleSectionNavigation, type ModuleSection } from "./module-section-menu";

function DocumentTitle({ doc }: { doc: DocumentRecord }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(documentName(doc.name));
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => renameDocument({ id: doc.id, name: documentDownloadName(documentName(name.trim()), doc.kind) }),
    onSuccess: () => {
      client.setQueriesData<DocumentRecord[]>({ queryKey: documentsKey, predicate: query => query.queryKey.length === 1 || query.queryKey[1] === doc.moduleId }, records => records?.map(record => record.id === doc.id ? { ...record, name: documentDownloadName(documentName(name.trim()), doc.kind) } : record));
      setOpen(false);
      void client.invalidateQueries({ queryKey: documentsKey });
    },
  });
  return <><button type="button" className="block max-w-full truncate text-left hover:text-foreground" aria-label="Rename document" onClick={() => { mutation.reset(); setName(documentName(doc.name)); setOpen(true); }}><MiddleTruncate text={documentName(doc.name)} /></button>
    <Dialog open={open} onOpenChange={value => { if (!mutation.isPending) setOpen(value); }}><DialogContent><form onSubmit={event => { event.preventDefault(); if (name.trim()) mutation.mutate(); }}>
      <DialogHeader><DialogTitle>Rename document</DialogTitle></DialogHeader>
      <div className="grid gap-2 py-4"><Label htmlFor="document-name">Name</Label><Input id="document-name" autoFocus value={name} onChange={event => setName(event.target.value)} disabled={mutation.isPending} required /></div>
      {mutation.error && <p role="alert" className="py-2 text-sm text-destructive">{mutation.error.message}</p>}
      <DialogFooter><DialogClose render={<Button variant="outline" disabled={mutation.isPending}>Cancel</Button>} /><Button type="submit" disabled={mutation.isPending || !name.trim()}>Rename</Button></DialogFooter>
    </form></DialogContent></Dialog>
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
                {/* Keep the section controls padded without adding to either separator gap. */}
                <BreadcrumbItem className="-ml-[7px] shrink-0 overflow-visible! has-[+[data-slot=breadcrumb-separator]]:-mr-[7px]">
                  <ModuleSectionMenu
                    page={page}
                    moduleId={scopedModuleId}
                    onNotes={() => editor?.commands.showDocument()}
                    onSectionRoot={desktop ? onSectionRoot : undefined}
                  />
                </BreadcrumbItem>
                {pdf && <>
                  <BreadcrumbSeparator>›</BreadcrumbSeparator>
                  <BreadcrumbItem className="min-w-0"><BreadcrumbPage aria-disabled={documentKinds[pdf.kind].editable ? undefined : true} role={documentKinds[pdf.kind].editable ? undefined : "link"} className="truncate whitespace-nowrap">{documentKinds[pdf.kind].editable ? <DocumentTitle key={pdf.id} doc={pdf} /> : <MiddleTruncate text={documentName(pdf.name)} />}</BreadcrumbPage></BreadcrumbItem>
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

