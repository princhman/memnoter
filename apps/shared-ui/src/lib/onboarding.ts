import { call, isSecondaryWindow, isTauri } from "./backend";
import { cardsChanged } from "./card-events";
import { contentKey } from "./content";
import { modulesCache } from "./modules";
import { IS_IOS } from "./platform";
import { queryClient } from "./query-client";
import { saveQueue } from "./saves";
import { appStore, forgetModule, saveState } from "./store";
import type { Module } from "./types";

declare global {
  interface Window {
    __MEMNOTER_ONBOARDING_PREVIEW__?: boolean;
    __MEMNOTER_ONBOARDING_DEBUG__?: boolean;
  }
}

// Recovery and the tour share the primary desktop window so a second window
// cannot remove the module while the walkthrough is running.
export const onboardingAvailable = !IS_IOS && (isTauri()
  ? window.__MEMNOTER_ONBOARDING_DEBUG__ === true && !isSecondaryWindow()
  : import.meta.env.DEV && window.__MEMNOTER_ONBOARDING_PREVIEW__ === true);
export const REPLAY_ONBOARDING = "memnoter:replay-onboarding";
export const ONBOARDING_SEEN = "app-preference:onboardingSeen";
const journalKey = "memnoter:onboarding-module";

type Journal = {
  name: string;
  id?: string;
  returnHref: string;
  openedModuleId: string | null;
  recentModuleIds: string[];
  sidebarOpen: boolean;
};

let creating: { journal: Journal; task?: Promise<string>; closing?: boolean } | undefined;

export function beginOnboardingModule(returnHref: string, sidebarOpen: boolean) {
  if (localStorage.getItem(journalKey)) throw new Error("A previous tour still needs to be cleaned up.");
  const { openedModuleId, recentModuleIds } = appStore.state;
  const journal = { name: `Biology (tour ${crypto.randomUUID()})`, returnHref, openedModuleId, recentModuleIds, sidebarOpen };
  localStorage.setItem(journalKey, JSON.stringify(journal));
  creating = { journal };
}

export function createModuleFromDialog(name: string) {
  const request = creating;
  if (!request) return call<string>("create_module", { name }).then(id => ({ id, tour: false }));
  request.task ??= (async () => {
    const id = await call<string>("create_module", { name: request.journal.name });
    // Record the ID before changing the recovery name, including across reloads.
    request.journal.id = id;
    localStorage.setItem(journalKey, JSON.stringify(request.journal));
    await call("rename_module", { moduleId: id, name });
    return id;
  })();
  return request.task.then(id => ({ id, tour: true }));
}

export function isOnboardingModule(id: string | undefined) {
  return !!id && creating?.journal.id === id;
}

export function canOpenTourModule(id: string) {
  return isOnboardingModule(id) && !creating?.closing;
}

export function prepareOnboardingCleanup() {
  if (!creating) return false;
  creating.closing = true;
  return true;
}

export async function cleanUpOnboardingModule() {
  const request = creating;
  await request?.task?.catch(() => undefined);
  const stored = localStorage.getItem(journalKey);
  if (!stored) return;
  const journal = JSON.parse(stored) as Journal;
  const modules = await call<Module[]>("modules");
  const module = modules.find(candidate => journal.id ? candidate.id === journal.id : candidate.name === journal.name);
  if (module) {
    saveQueue.drop(module.id);
    await call("delete_module", { moduleId: module.id });
    forgetModule(module.id);
    await queryClient.cancelQueries({ queryKey: contentKey(module.id) });
    queryClient.removeQueries({ queryKey: contentKey(module.id) });
    modulesCache.remove(module.id);
    cardsChanged();
  }
  appStore.setState(state => ({
    ...state,
    openedModuleId: journal.openedModuleId,
    recentModuleIds: journal.recentModuleIds,
    sidebarOpen: journal.sidebarOpen,
  }));
  saveState();
  creating = undefined;
  localStorage.removeItem(journalKey);
  return journal.returnHref;
}

export async function recoverOnboardingModule() {
  if (!onboardingAvailable) return;
  const href = await cleanUpOnboardingModule();
  if (href) window.history.replaceState(window.history.state, "", href);
}
