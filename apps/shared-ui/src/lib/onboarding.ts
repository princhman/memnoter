import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { agentPanel, agentSettings, setAgentPanel, setAgentSettings } from "./agent/settings";
import { call, isOnboardingSandbox, isSecondaryWindow, isTauri } from "./backend";
import { cardsChanged } from "./card-events";
import { contentKey } from "./content";
import { modulesCache } from "./modules";
import { IS_IOS } from "./platform";
import { queryClient } from "./query-client";
import { clearParkedReview } from "./review-resume";
import { saveQueue } from "./saves";
import { appStore, forgetModule, saveState } from "./store";
import { forgetModuleTodos } from "./todos";
import { documentsKey } from "./use-documents";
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
  ? !isSecondaryWindow() && (isOnboardingSandbox() || window.__MEMNOTER_ONBOARDING_DEBUG__ === true)
  : import.meta.env.DEV && window.__MEMNOTER_ONBOARDING_PREVIEW__ === true);
export const REPLAY_ONBOARDING = "memnoter:replay-onboarding";
export const ONBOARDING_SEEN = "app-preference:onboardingSeen";
export const canTakeOnboardingTour = !IS_IOS &&
  (onboardingAvailable || (isTauri() && !isSecondaryWindow()));
// The tour window offers to start over instead of opening another tour.
export const onboardingTourLabel = isOnboardingSandbox() ? "Restart the tour" : "Take the tour";

export async function takeOnboardingTour() {
  try {
    // The debug copy and browser preview still replay in their current window.
    if (onboardingAvailable && (isOnboardingSandbox() || !isTauri() || (await call<{ offlinePreview: boolean }>("sync_status")).offlinePreview)) {
      window.dispatchEvent(new Event(REPLAY_ONBOARDING));
    } else {
      await invoke("launch_onboarding_sandbox");
    }
  } catch (error) {
    toast.error("Could not open the tour", { description: String(error) });
  }
}

const journalKey = "memnoter:onboarding-module";

type Journal = {
  name: string;
  id?: string;
  returnHref: string;
  openedModuleId: string | null;
  recentModuleIds: string[];
  sidebarOpen: boolean;
  agent?: { enabled: boolean; open: boolean };
};

let creating: { journal: Journal; task?: Promise<string>; closing?: boolean } | undefined;

export async function beginOnboardingModule(returnHref: string, sidebarOpen: boolean, signal: AbortSignal) {
  const offline = isTauri();
  if (offline && !(await call<{ offlinePreview: boolean }>("sync_status")).offlinePreview) {
    throw new Error("The walkthrough requires a permanently offline preview vault.");
  }
  signal.throwIfAborted();
  if (localStorage.getItem(journalKey)) {
    // A reload or code reload can leave the journal of a tour this page no
    // longer runs. Clean that up first; only a tour still running here blocks.
    if (creating && !creating.closing) throw new Error("A previous tour still needs to be cleaned up.");
    creating = undefined;
    await cleanUpOnboardingModule();
    signal.throwIfAborted();
  }
  const { openedModuleId, recentModuleIds } = appStore.state;
  const journal = { name: `Biology (tour ${crypto.randomUUID()})`, returnHref, openedModuleId, recentModuleIds, sidebarOpen,
    agent: { enabled: agentSettings.state.enabled, open: agentPanel.state.open } };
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

// The tour turns the agent chat on to show it, so put the user's choice back.
export function restoreTourAgent(journal = creating?.journal) {
  const agent = journal?.agent;
  if (!agent) return;
  if (agentSettings.state.enabled !== agent.enabled) setAgentSettings({ enabled: agent.enabled });
  if (agentPanel.state.open !== agent.open) setAgentPanel({ open: agent.open });
}

export async function cleanUpOnboardingModule() {
  const request = creating;
  await request?.task?.catch(() => undefined);
  const stored = localStorage.getItem(journalKey);
  if (!stored) return;
  const journal = JSON.parse(stored) as Journal;
  restoreTourAgent(journal);
  const modules = await call<Module[]>("modules");
  const module = modules.find(candidate => journal.id ? candidate.id === journal.id : candidate.name === journal.name);
  if (module) {
    saveQueue.drop(module.id);
    await call(isTauri() ? "delete_onboarding_module" : "delete_module", { moduleId: module.id });
    await forgetModuleTodos(module.id);
    await queryClient.invalidateQueries({ queryKey: documentsKey });
    clearParkedReview({ module: module.id });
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
