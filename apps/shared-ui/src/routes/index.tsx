import { IconTooltip } from "@/components/ui/icon-tooltip";
import { MiddleTruncate } from "@/components/middle-truncate";
import { ShortcutList } from "@/components/shortcut-list";
import { action, formatKeys } from "@/lib/shortcuts";
import { useModules } from "@/lib/modules";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { isSecondaryWindow, call as invoke } from "../lib/backend.ts";
import { useSelector } from "@tanstack/react-store";
import { FileText, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useSidebar } from "@/components/ui/sidebar";
import { NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { appStore, setOpenedModule } from "@/lib/store";
import { syncDownloadLabel, syncStatusStore } from "@/lib/sync/manager";
import type { Module } from "@/lib/types";
import appIcon from "../../../../brand/icon-purple-256.png";

const RECENT_SHOWN = 5;

// Reopen the last module only on launch; later visits to "/" are deliberate.
let hasRestoredModule = false;

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    if (hasRestoredModule) return;
    hasRestoredModule = true;

    const moduleId = isSecondaryWindow()
      ? appStore.state.openedModuleId ?? window.__memnoterInitialModule
      : appStore.state.openedModuleId;
    if (!moduleId) return;

    const modules = await invoke<Module[]>("modules").catch(() => []);
    if (!modules.some((module) => module.id === moduleId)) {
      setOpenedModule(null);
      return;
    }

    throw redirect({ to: "/$moduleId", params: { moduleId }, replace: true });
  },
  component: Index,
});

function Index() {
  const { data: modules } = useModules();
  const recentIds = useSelector(appStore, (state) => state.recentModuleIds);
  const downloading = useSelector(syncStatusStore, state => state.initialDownload ? syncDownloadLabel(state) : null);
  const { isMobile, openMobile, open } = useSidebar();
  const showSidebarStatus = downloading && modules?.length === 0 && (isMobile ? openMobile : open);

  // Recently opened ones first, then the rest in the sidebar's order.
  const byId = new Map(modules?.map((module) => [module.id, module]));
  const recent = [
    ...recentIds.flatMap((id) => byId.get(id) ?? []),
    ...(modules ?? []).filter((module) => !recentIds.includes(module.id)),
  ].slice(0, RECENT_SHOWN);

  return (
    <div className="mx-auto flex w-full max-w-md flex-col px-4 items-center gap-8 py-12 text-center">
      <div className="flex flex-col items-center gap-3">
        <img src={appIcon} alt="" className="size-16 rounded-2xl" draggable={false} />
        <div>
          <h1 className="font-heading text-2xl font-semibold">Memnoter</h1>
          <p className={`text-sm text-muted-foreground ${showSidebarStatus ? "invisible" : ""}`} role={downloading && !modules?.length && !showSidebarStatus ? "status" : undefined}>
            {modules?.length
              ? "Pick up where you left off, or start something new."
              : downloading ?? "Create your first module to start taking notes."}
          </p>
        </div>
        <IconTooltip label="New module" hint={formatKeys(action("module.new").keys)}><Button onClick={() => requestApp(NEW_MODULE_EVENT)}>
          <Plus />
          New module
        </Button></IconTooltip>
      </div>

      {recent.length > 0 && (
        <section aria-labelledby="recent-modules" className="w-full text-left">
          <h2
            id="recent-modules"
            className="px-2 pb-1 text-xs font-medium text-muted-foreground"
          >
            Recent
          </h2>
          <ul className="grid grid-cols-1 gap-0.5">
            {recent.map((module) => (
              <li key={module.id}>
                <Link
                  to="/$moduleId"
                  params={{ moduleId: module.id }}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent focus-visible:outline-none"
                >
                  <FileText className="size-4 shrink-0 text-muted-foreground" />
                  <MiddleTruncate text={module.name} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="shortcuts" className="w-full text-left">
        <h2
          id="shortcuts"
          className="px-2 pb-1 text-xs font-medium text-muted-foreground"
        >
          Shortcuts
        </h2>
        <ShortcutList />
      </section>
    </div>
  );
}
