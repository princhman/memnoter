import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useSelector } from "@tanstack/react-store";
import { useFileRowHover } from "@/components/file-row";
import { ReferencesPlace } from "@/components/references-place";
import { useModules } from "@/lib/modules";
import { appStore } from "@/lib/store";

export const Route = createFileRoute("/references")({ component: References });

/** Every module's references, without its files. */
function References() {
  const enabled = useSelector(appStore, state => state.references);
  const navigate = Route.useNavigate();
  const { data: modules = [], error, isPending } = useModules();
  const { boundary, clear } = useFileRowHover();
  if (!enabled) return <Navigate to="/files" replace />;
  return <div ref={boundary} onPointerLeave={clear} className="mx-auto grid w-full max-w-md grid-cols-1 gap-5 px-4 pb-8">
    {error && <p role="alert" className="text-center text-sm text-destructive">{error.message}</p>}
    {!isPending && !modules.length && <p className="text-center text-sm text-muted-foreground">Create a module to keep references in.</p>}
    {modules.map(module => <section key={module.id} aria-label={module.name || "Untitled module"}>
      <h2 className="mb-1 truncate px-2 py-1.5 text-sm font-semibold">{module.name || "Untitled module"}</h2>
      <ReferencesPlace moduleId={module.id} moduleName={module.name || "Untitled module"}
        onOpenPage={doc => void navigate({ to: "/files/$documentId", params: { documentId: doc.id } })} />
    </section>)}
  </div>;
}
