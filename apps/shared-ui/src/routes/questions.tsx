import { NoteWithPdfs } from "@/components/note-with-pdfs";
import { updatePdfPane, useAnyWorksheetOpen } from "@/lib/pdf-pane";
import { createFileRoute, Link } from "@tanstack/react-router";
import { QuestionBank } from "@/components/question-bank";
import { useBankGate } from "@/lib/question-bank";
import { useModules } from "@/lib/modules";

export const Route = createFileRoute("/questions")({
  validateSearch: (search: Record<string, unknown>): { module?: string; question?: string; worksheet?: string } => {
    if (typeof search.module !== "string") return {};
    if (typeof search.question === "string") return { module: search.module, question: search.question };
    if (typeof search.worksheet === "string") return { module: search.module, worksheet: search.worksheet };
    return { module: search.module };
  },
  component: Questions,
});

function Questions() {
  const { module: moduleId, question, worksheet } = Route.useSearch();
  const navigate = Route.useNavigate();
  const bankEnabled = useBankGate();
  const { data: modules = [], isPending, error } = useModules();
  // A worksheet takes the page: the header names it, so no module heading or other banks.
  const worksheetModule = useAnyWorksheetOpen();
  if (!bankEnabled) return <p className="text-center text-sm text-muted-foreground">Questions are not available.</p>;
  const scopedModules = modules.filter(module => moduleId ? module.id === moduleId : !worksheetModule || module.id === worksheetModule);
  if (moduleId && scopedModules.length) return <NoteWithPdfs moduleId={moduleId} showModulePage={false}>
    <QuestionBank key={moduleId} moduleId={moduleId} headerToolbar questionReference={question} worksheetReference={worksheet}
      onCloseWorksheetReference={() => { if (worksheet) void navigate({ to: "/questions", search: { module: moduleId }, replace: true }); }}
      onOpenSource={documentId => updatePdfPane(moduleId, { open: true, active: documentId })} />
  </NoteWithPdfs>;
  return <div className="app-scroll-container h-full overflow-y-auto"><div className="questions-all mx-auto w-full max-w-(--page-width) space-y-8 px-4 pt-8 pb-4">
    {error && <p role="alert" className="text-sm text-destructive">{error.message}</p>}
    {isPending && <p className="text-sm text-muted-foreground">Loading…</p>}
    {!isPending && !error && !scopedModules.length && <p className="text-sm text-muted-foreground">{moduleId ? "Module not found." : "Create a module to start collecting questions."}</p>}
    {!isPending && !error && scopedModules.length > 0 && !moduleId && !worksheetModule && <p className="questions-all-empty text-sm text-muted-foreground">Open a PDF and choose <span className="text-foreground">Crop question</span> to add questions.</p>}
    {scopedModules.map(module => <section key={module.id} className="questions-module" aria-label={module.name || "Untitled module"}>
      {/* As in Files, a module's heading opens Questions for that module alone. */}
      {!moduleId && !worksheetModule && <h2 className="mb-3 text-sm font-medium text-muted-foreground">
        <Link to="/questions" search={{ module: module.id }} title={module.name || "Untitled module"}
          className="-mx-2 block truncate rounded-md px-2 py-1.5 outline-hidden hover:bg-accent hover:text-accent-foreground focus-visible:inset-ring-2 focus-visible:inset-ring-ring">
          {module.name || "Untitled module"}
        </Link>
      </h2>}
      <QuestionBank moduleId={module.id} hideWhenEmpty={!moduleId} onOpenSource={documentId => { void navigate({ to: "/questions", search: { module: module.id } }); updatePdfPane(module.id, { open: true, active: documentId }); }} />
    </section>)}
  </div></div>;
}
