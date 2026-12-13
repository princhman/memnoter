import { Home } from "@/components/home";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { isSecondaryWindow, call as invoke } from "../lib/backend.ts";
import { appStore, setOpenedModule } from "@/lib/store";
import type { Module } from "@/lib/types";

// Reopen the last module only on launch; later visits to "/" are deliberate.
let hasRestoredModule = false;

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): { module?: string } =>
    typeof search.module === "string" ? { module: search.module } : {},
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
  component: Home,
});
