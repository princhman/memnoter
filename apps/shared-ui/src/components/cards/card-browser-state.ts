import type { BrowseCardSort, BrowserCardState, CardFlag } from "@/lib/card-state";

export let ROW_HEIGHT = 34;
/** A touch host sets taller rows once, before any browser renders. */
export function setCardRowHeight(height: number) { ROW_HEIGHT = height; }
export const HEADER_HEIGHT = 33;
export const CARD_PAGE_SIZE = 96;

export const CARD_COLUMNS: readonly {
  id: BrowseCardSort;
  label: string;
  width: number;
  numeric?: boolean;
  primary?: boolean;
}[] = [
  { id: "question", label: "Question", width: 150, primary: true },
  { id: "answer", label: "Answer", width: 130, primary: true },
  { id: "module", label: "Module", width: 124 },
  { id: "state", label: "State", width: 102 },
  { id: "due", label: "Due", width: 112, numeric: true },
  { id: "created", label: "Created", width: 104, numeric: true },
  { id: "interval", label: "Interval", width: 72, numeric: true },
  { id: "lapses", label: "Lapses", width: 70, numeric: true },
  { id: "reviews", label: "Reviews", width: 81, numeric: true },
  { id: "difficulty", label: "Difficulty", width: 92, numeric: true },
  { id: "tags", label: "Tags", width: 176 },
  { id: "flag", label: "Flag", width: 101 },
];

export const FILTER_STATES: readonly { state: BrowserCardState; label: string }[] = [
  { state: "due", label: "Due" }, { state: "new", label: "New" }, { state: "learning", label: "Learning" },
  { state: "review", label: "Review" }, { state: "suspended", label: "Suspended" }, { state: "buried", label: "Buried" },
  { state: "leech", label: "Leech" },
];

const COLUMNS_KEY = "memnoter:cards:columns";
export type ColumnPreferences = {
  hidden: BrowseCardSort[];
  widths: Partial<Record<BrowseCardSort, number>>;
};
const defaultHidden: BrowseCardSort[] = ["interval", "lapses", "reviews", "difficulty", "tags", "flag"];

export function readCardColumns(): ColumnPreferences {
  try {
    const data: Partial<ColumnPreferences> = JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? "{}");
    return {
      hidden: Array.isArray(data.hidden) ? CARD_COLUMNS.filter(column => column.id !== "question" && data.hidden?.includes(column.id)).map(column => column.id) : defaultHidden,
      widths: Object.fromEntries(CARD_COLUMNS.flatMap(({ id }) => {
        const width = data.widths?.[id];
        return typeof width === "number" && width >= 56 && width <= 700 ? [[id, width]] : [];
      })),
    };
  } catch {
    return { hidden: defaultHidden, widths: {} };
  }
}

export function rememberCardColumns(columns: ColumnPreferences) {
  try { localStorage.setItem(COLUMNS_KEY, JSON.stringify(columns)); }
  catch { /* The current view can still use its in-memory preferences. */ }
}

export type CardFilters = { states: BrowserCardState[]; flag?: CardFlag; tag?: string };
export type CardBrowserView = {
  text: string;
  filters: CardFilters;
  sort: BrowseCardSort;
  descending: boolean;
  focused?: string;
  anchor?: string;
  selected: Set<string>;
  details: boolean;
  top: number;
  left: number;
};

const views = new Map<string, CardBrowserView>();
const viewKey = "memnoter:cards:view";
const importKey = "memnoter:cards:import";
const recentImports = new Map<string, string[]>();

// An import may have thousands of cards. Keep only its reference in the URL.
export function stageImportedCards(cardIds: string[]) {
  const id = crypto.randomUUID();
  recentImports.set(id, cardIds);
  if (recentImports.size > 8) recentImports.delete(recentImports.keys().next().value!);
  try { sessionStorage.setItem(importKey, JSON.stringify({ id, cardIds })); }
  catch { /* Large imports can still be browsed in the current window. */ }
  return id;
}

export function importedCards(id: string): string[] | undefined {
  const cards = recentImports.get(id);
  if (cards) return cards;
  try {
    const saved = JSON.parse(sessionStorage.getItem(importKey) ?? "null");
    if (saved?.id === id && Array.isArray(saved.cardIds)) {
      recentImports.set(id, saved.cardIds);
      return saved.cardIds;
    }
  } catch { /* Storage may be unavailable. */ }
}

function restoredView(moduleId?: string): CardBrowserView | undefined {
  try {
    const saved = JSON.parse(sessionStorage.getItem(viewKey) ?? "null");
    if (saved?.scope !== (moduleId ?? "") || !Array.isArray(saved?.view?.selected)) return;
    return { ...saved.view, selected: new Set<string>(saved.view.selected) };
  } catch {
    return;
  }
}
export function getCardBrowserView(moduleId?: string): CardBrowserView {
  return views.get(moduleId ?? "") ?? restoredView(moduleId) ?? {
    text: "", filters: { states: [] }, sort: "created", descending: true,
    selected: new Set(), details: false, top: 0, left: 0,
  };
}

export function rememberCardBrowserView(moduleId: string | undefined, view: CardBrowserView) {
  const key = moduleId ?? "";
  views.delete(key);
  views.set(key, view);
  if (views.size > 16) views.delete(views.keys().next().value!);
}

export function persistCardBrowserView(moduleId?: string) {
  const view = getCardBrowserView(moduleId);
  try {
    sessionStorage.setItem(viewKey, JSON.stringify({ scope: moduleId ?? "", view: { ...view, selected: [...view.selected] } }));
  } catch { /* The current window still retains its view. */ }
}
