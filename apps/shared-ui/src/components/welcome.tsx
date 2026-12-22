import { useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { Layers, Plus } from "lucide-react";
import { IMPORT_ANKI_EVENT, NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { capabilities } from "@/lib/backend";
import { useModules } from "@/lib/modules";

function Start({ icon: Icon, title, line, event }: { icon: typeof Plus; title: string; line: string; event: string }) {
  return <button type="button" onClick={() => requestApp(event)}
    className="flex w-full cursor-pointer items-center gap-4 rounded-2xl px-4 py-3 text-left hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring">
    <Icon aria-hidden="true" className="size-5 shrink-0 text-control-accent" />
    <span className="min-w-0">
      <span className="block text-sm font-medium">{title}</span>
      <span className="block text-sm text-muted-foreground">{line}</span>
    </span>
  </button>;
}

// "/" with no modules. With modules it redirects, so ones that arrive while
// this is open (synced from another device) run that redirect again.
export function Welcome() {
  const router = useRouter();
  const { data: modules, isSuccess } = useModules();
  useEffect(() => {
    if (modules?.length) void router.invalidate();
  }, [modules?.length, router]);
  if (!isSuccess || modules.length) return null;
  return <div className="mx-auto flex min-h-full w-full max-w-sm flex-col justify-center gap-1 pb-16">
    <h1 className="sr-only">Get started</h1>
    <Start icon={Plus} title="New module" line="Notes, files and cards for a subject" event={NEW_MODULE_EVENT} />
    {capabilities.folderImport && <Start icon={Layers} title="Import cards" line="From Anki, RemNote, Quizlet or a CSV file" event={IMPORT_ANKI_EVENT} />}
  </div>;
}
