import { isCitationStyle, type CitationStyle } from "./references/styles.ts";
import type { NativeViewState } from "../editor-host/protocol";
import { capabilities, postNativeEvent, isSecondaryWindow, isTauri, listen, windowViewStorage } from "./backend.ts";
import { createStore, useSelector } from "@tanstack/react-store";

export type ModulePage = "notes" | "questions";

// Where the reader was in a module, restored when it is opened again.
export type ModuleView = {
  scrollTop: number;
  // The top-level block at the top of the viewport and its offset from it.
  // Missing in views saved before anchoring existed; scrollTop is the fallback.
  scrollAnchor?: { pos: number; offset: number };
  anchor: number;
  head: number;
  focusedSection: number | null;
  // Table-of-contents ids of folded headings. Missing in views saved before
  // folding existed.
  foldedSections?: string[];
};

type ModuleNavigationPreference = "sidebarSections" | "foldableBlocksInOutline";
type ModuleNavigationOverrides = Record<string, Partial<Record<ModuleNavigationPreference, boolean>>>;

export type ReferenceDestinations = {
  reference?: { moduleId: string; groupId?: string };
  page?: { moduleId: string; folderId?: string };
};

type appState = {
  openedModuleId: string | null;
  modulePageByModule: Record<string, ModulePage>;
  viewByModule: Record<string, ModuleView>;
  sidebarOpen: boolean;
  // Most recently opened first, for the welcome screen.
  recentModuleIds: string[];
  // Review shows a card due soon when none is due yet, as Anki does.
  learnAhead: boolean;
  skipCardsCreatedToday: boolean;
  autoplayAudio: boolean;
  // Review asks for basic and cloze answers to be typed, as Anki can.
  typeAnswer: boolean;
  // List foldable block titles under their heading in the outline popup.
  foldableBlocksInOutline: boolean;
  sidebarSections: boolean;
  moduleNavigation: ModuleNavigationOverrides;
  autoCorrectPastedImages: boolean;
  swipeToNavigate: boolean;
  // The References feature: nothing about it shows while this is off.
  references: boolean;
  // How this device writes citations and bibliographies.
  citationStyle: CitationStyle;
  // Where the browser extension saves on this device; absent means last used.
  referenceDestinations: ReferenceDestinations;
};

declare global {
  interface Window { __memnoterViewState?: Partial<NativeViewState>; }
}

const RECENT_LIMIT = 20;

const STORAGE_KEY = "app-state";
const MODULE_NAVIGATION_KEY = "app-preference:moduleNavigation";
const CITATION_STYLE_KEY = "app-preference:citationStyle";
const DESTINATIONS_KEY = "app-preference:referenceDestinations";
const SAVE_DEBOUNCE_MS = 250;
const preferenceNames = ["learnAhead", "skipCardsCreatedToday", "autoplayAudio", "typeAnswer", "foldableBlocksInOutline", "sidebarSections", "swipeToNavigate", "references"] as const;
type Preference = typeof preferenceNames[number];
const preferenceKey = (name: Preference) => `app-preference:${name}`;

const defaultState: appState = {
  openedModuleId: null,
  modulePageByModule: {},
  viewByModule: {},
  sidebarOpen: true,
  recentModuleIds: [],
  learnAhead: false,
  skipCardsCreatedToday: false,
  autoplayAudio: true,
  typeAnswer: false,
  foldableBlocksInOutline: false,
  sidebarSections: false,
  moduleNavigation: {},
  autoCorrectPastedImages: false,
  swipeToNavigate: true,
  references: false,
  citationStyle: "apa",
  referenceDestinations: {},
};

function normalizeState(value: Partial<appState> | null): appState {
  const state = { ...defaultState, ...value };
  state.autoCorrectPastedImages = state.autoCorrectPastedImages === true;
  if (!isCitationStyle(state.citationStyle)) state.citationStyle = "apa";
  const pages = state.modulePageByModule;
  state.modulePageByModule = pages && typeof pages === "object" && !Array.isArray(pages)
    ? Object.fromEntries(Object.entries(pages).filter(([, page]) => page === "notes" || page === "questions"))
    : {};
  if (!state.viewByModule || typeof state.viewByModule !== "object" || Array.isArray(state.viewByModule)) state.viewByModule = {};
  if (!Array.isArray(state.recentModuleIds)) state.recentModuleIds = [];
  return state;
}

function loadState(): appState {
  try {
    // Custom WKURLSchemeHandler origins do not provide reliable Web Storage.
    if (capabilities.nativeViewState) {
      return normalizeState({ ...window.__memnoterViewState, skipCardsCreatedToday: false });
    }
    const saved = localStorage.getItem(STORAGE_KEY);
    // Merge so state saved by older versions picks up new fields.
    const mainState = normalizeState(saved ? JSON.parse(saved) : null);
    if (!isTauri()) return mainState;
    const view = isSecondaryWindow()
      ? normalizeState(JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null"))
      : mainState;
    for (const name of preferenceNames) {
      const stored = localStorage.getItem(preferenceKey(name));
      view[name] = stored === null ? mainState[name] : stored === "true";
    }
    const style = localStorage.getItem(CITATION_STYLE_KEY);
    view.citationStyle = isCitationStyle(style) ? style : mainState.citationStyle;
    const destinations = localStorage.getItem(DESTINATIONS_KEY);
    view.referenceDestinations = destinations ? JSON.parse(destinations) ?? {} : mainState.referenceDestinations;
    const navigation = localStorage.getItem(MODULE_NAVIGATION_KEY);
    view.moduleNavigation = navigation ? JSON.parse(navigation) ?? {} : mainState.moduleNavigation;
    return view;
  } catch (error) {
    console.error("Failed to load saved app state:", error);
    return defaultState;
  }
}

export const appStore = createStore(loadState());

// Scrolling updates the view often; batch the disk writes.
let saveTimeout: number | undefined;

export function saveState() {
  window.clearTimeout(saveTimeout);
  saveTimeout = undefined;
  if (capabilities.nativeViewState) {
    const { skipCardsCreatedToday: _, ...viewState } = appStore.state;
    postNativeEvent("viewState", viewState);
    return;
  }
  try {
    windowViewStorage().setItem(STORAGE_KEY, JSON.stringify(appStore.state));
  } catch (error) {
    console.error("Failed to save app state:", error);
  }
}

appStore.subscribe(() => {
  window.clearTimeout(saveTimeout);
  saveTimeout = window.setTimeout(saveState, SAVE_DEBOUNCE_MS);
});

window.addEventListener("pagehide", saveState);
window.addEventListener("beforeunload", saveState);

export function setOpenedModule(moduleId: string | null) {
  if (appStore.state.openedModuleId === moduleId) return;
  appStore.setState((state) => ({
    ...state,
    openedModuleId: moduleId,
    recentModuleIds: moduleId
      ? [
          moduleId,
          ...state.recentModuleIds.filter((id) => id !== moduleId),
        ].slice(0, RECENT_LIMIT)
      : state.recentModuleIds,
  }));
}

export function saveModuleView(moduleId: string, view: ModuleView) {
  appStore.setState((state) => ({
    ...state,
    viewByModule: { ...state.viewByModule, [moduleId]: view },
  }));
}

export function useModulePage(moduleId: string | null | undefined): ModulePage {
  return useSelector(appStore, state => moduleId ? state.modulePageByModule[moduleId] ?? "notes" : "notes");
}

export function setModulePage(moduleId: string, page: ModulePage) {
  if (appStore.state.modulePageByModule[moduleId] === page) return;
  appStore.setState(state => ({
    ...state,
    modulePageByModule: { ...state.modulePageByModule, [moduleId]: page },
  }));
  saveState();
}

// Drop only presentation state; note content and recent destinations are separate.
export function clearModuleView(moduleId: string) {
  appStore.setState((state) => {
    const { [moduleId]: _, ...viewByModule } = state.viewByModule;
    return { ...state, viewByModule };
  });
  saveState();
}

export function forgetModule(moduleId: string) {
  appStore.setState((state) => {
    const { [moduleId]: _, ...viewByModule } = state.viewByModule;
    const { [moduleId]: _page, ...modulePageByModule } = state.modulePageByModule;
    return {
      ...state,
      openedModuleId:
        state.openedModuleId === moduleId ? null : state.openedModuleId,
      viewByModule,
      modulePageByModule,
      recentModuleIds: state.recentModuleIds.filter((id) => id !== moduleId),
    };
  });
}

export function setSidebarOpen(open: boolean) {
  appStore.setState((state) => ({ ...state, sidebarOpen: open }));
}

function setPreference(name: Preference, value: boolean) {
  if (isTauri()) {
    try { localStorage.setItem(preferenceKey(name), String(value)); } catch { /* Storage may be unavailable. */ }
  }
  appStore.setState(state => ({ ...state, [name]: value }));
}

if (isTauri()) {
  window.addEventListener("storage", event => {
    if (event.key === MODULE_NAVIGATION_KEY && event.newValue !== null) {
      const moduleNavigation = JSON.parse(event.newValue) as ModuleNavigationOverrides;
      appStore.setState(state => ({ ...state, moduleNavigation }));
      return;
    }
    if (event.key === DESTINATIONS_KEY && event.newValue) {
      const referenceDestinations = JSON.parse(event.newValue) as ReferenceDestinations;
      appStore.setState(state => ({ ...state, referenceDestinations }));
      return;
    }
    if (event.key === CITATION_STYLE_KEY && isCitationStyle(event.newValue)) {
      const citationStyle = event.newValue;
      appStore.setState(state => ({ ...state, citationStyle }));
      return;
    }
    const name = preferenceNames.find(name => preferenceKey(name) === event.key);
    if (name && event.newValue !== null) {
      const value = event.newValue === "true";
      if (appStore.state[name] !== value) appStore.setState(state => ({ ...state, [name]: value }));
    }
  });
}

export function moduleNavigationPreference(state: appState, moduleId: string, name: ModuleNavigationPreference) {
  return state.moduleNavigation[moduleId]?.[name] ?? state[name];
}

export function setModuleNavigationPreference(moduleId: string, name: ModuleNavigationPreference, value: boolean) {
  appStore.setState(state => ({
    ...state,
    moduleNavigation: {
      ...state.moduleNavigation,
      [moduleId]: { ...state.moduleNavigation[moduleId], [name]: value },
    },
  }));
  if (isTauri()) {
    try {
      localStorage.setItem(MODULE_NAVIGATION_KEY, JSON.stringify(appStore.state.moduleNavigation));
    } catch { /* Storage may be unavailable. */ }
  }
  saveState();
}

export function setSwipeToNavigate(enabled: boolean) {
  setPreference("swipeToNavigate", enabled);
}

export function setReferences(enabled: boolean) {
  setPreference("references", enabled);
}

export function setReferenceDestinations(referenceDestinations: ReferenceDestinations) {
  if (isTauri()) {
    try { localStorage.setItem(DESTINATIONS_KEY, JSON.stringify(referenceDestinations)); } catch { /* Storage may be unavailable. */ }
  }
  appStore.setState(state => ({ ...state, referenceDestinations }));
}

export function setCitationStyle(citationStyle: CitationStyle) {
  if (isTauri()) {
    try { localStorage.setItem(CITATION_STYLE_KEY, citationStyle); } catch { /* Storage may be unavailable. */ }
  }
  appStore.setState(state => ({ ...state, citationStyle }));
}

export function setAutoCorrectPastedImages(autoCorrectPastedImages: boolean) {
  appStore.setState(state => ({ ...state, autoCorrectPastedImages }));
}

export function setAutoplayAudio(autoplayAudio: boolean) {
  setPreference("autoplayAudio", autoplayAudio);
}

export function setTypeAnswer(typeAnswer: boolean) {
  setPreference("typeAnswer", typeAnswer);
}

export function setLearnAhead(learnAhead: boolean) {
  setPreference("learnAhead", learnAhead);
}

export function setSkipCardsCreatedToday(skipCardsCreatedToday: boolean) {
  setPreference("skipCardsCreatedToday", skipCardsCreatedToday);
}

if (capabilities.nativeViewState) {
  void listen<Pick<appState, "learnAhead" | "autoCorrectPastedImages">>("editorPreferences", ({ payload }) => {
    const { learnAhead, autoCorrectPastedImages } = payload;
    if (appStore.state.learnAhead !== learnAhead || appStore.state.autoCorrectPastedImages !== autoCorrectPastedImages) {
      appStore.setState(state => ({ ...state, learnAhead, autoCorrectPastedImages }));
    }
  });
  void listen<boolean>("skip-cards-created-today", ({ payload }) => {
    if (appStore.state.skipCardsCreatedToday !== payload) setSkipCardsCreatedToday(payload);
  });
}
