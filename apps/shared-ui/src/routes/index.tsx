import { Welcome } from "@/components/welcome";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { isSecondaryWindow, call as invoke } from "../lib/backend.ts";
import { appStore, setOpenedModule } from "@/lib/store";
import type { Module } from "@/lib/types";

// Where "/" leads when there are modules but no note to reopen: after the open
// module is deleted, and on a launch with nothing to restore.
const START_PAGE = { to: "/review" } as const;

// Reopen the last module only when the app starts here; later visits are not a launch.
let launching = window.location.pathname === "/";

export const Route = createFileRoute("/")({
  beforeLoad: async () => {
    const reopen = !launching ? null : isSecondaryWindow()
      ? appStore.state.openedModuleId ?? window.__memnoterInitialModule
      : appStore.state.openedModuleId;
    launching = false;

    const modules = await invoke<Module[]>("modules").catch(() => []);
    if (reopen) {
      if (modules.some((module) => module.id === reopen)) {
        throw redirect({ to: "/$moduleId", params: { moduleId: reopen }, replace: true });
      }
      setOpenedModule(null);
    }
    if (modules.length) throw redirect({ ...START_PAGE, replace: true });
  },
  component: Welcome,
});
