import { reviewHomeState } from "@/lib/review-resume";
import { requestCardExport } from "@/lib/card-export";
import { isTauri } from "@/lib/backend";
import { useRouter } from "@tanstack/react-router";
import { CirclePause, CirclePlay, Pencil, Play, Tag, X } from "lucide-react";
import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent,
} from "react";
import { toast } from "sonner";
import { FIND_EVENT, NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { cardDueTimes } from "@/lib/card-due-date";
import { requestCardReveal } from "@/lib/card-reveal";
import { parseCardSearch } from "@/lib/card-search";
import { browseCards, editCardsInBrowser, studyDay, undoCardsInBrowser, type BrowseCardSort, type CardBrowserReceipt, type CardFlag, type CardStateEdit } from "@/lib/card-state";
import { stageCardStudy } from "@/lib/card-study-selection";
import { useModules } from "@/lib/modules";
import { useNativeHistory } from "@/lib/native-history";
import { queryClient } from "@/lib/query-client";
import { REVIEW_CARD_KEYS } from "@/lib/review-keys";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { setModulePage } from "@/lib/store";
import { useModuleSectionNavigation } from "../module-section-menu";
import { Button } from "../ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../ui/context-menu";
import { ToolButton } from "../ui/tool-button";
import {
  CardActionMenuItems, CardActionsMenu, CardFlagPicker, RemoveFlashcardDialog, CardForgetDialog, CardSetDueDialog, CardTagEditor,
  type CardAction,
} from "./card-actions";
import {
  CARD_COLUMNS, HEADER_HEIGHT, ROW_HEIGHT, getCardBrowserView, readCardColumns, rememberCardBrowserView,
  rememberCardColumns, persistCardBrowserView, type CardFilters,
} from "./card-browser-state";
import { CardBrowserToolbar, NoCards } from "./card-browser-toolbar";
import { CardGrid } from "./card-grid";
import { CardPreview } from "./card-preview";
import { reserveToastBottomBar } from "@/components/ui/sonner";
import { cardBrowseQuery, INITIAL_GRID_HEIGHT, useBrowseCards, useBrowserTags, useCardSearchText } from "./use-browse-cards";
import "./card-browser.css";

type EditingAction = "tags" | "due" | "forget";
type HistoryEntry = CardBrowserReceipt;
const undoStack: HistoryEntry[] = [];
const redoStack: HistoryEntry[] = [];
const changeToast = "card-browser-change";

function cardCount(count: number) {
  return `${count.toLocaleString()} ${count === 1 ? "card" : "cards"}`;
}

function isTyping() {
  return !!document.activeElement?.closest("input, textarea, [contenteditable], [role='dialog'], [role='menu'], [role='listbox']");
}

/** Where the browser leads; the desktop routes, or a host's own screens. */
export interface CardBrowserActions {
  openNote: (moduleId: string, cardId: string) => Promise<void> | void;
  study: (cardStudy: string, moduleId?: string) => void;
  goToNotes: (moduleId: string) => void;
}

type CardBrowserProps = {
  moduleId?: string;
  scope?: string;
  cardIds?: string[];
  showAll: () => void;
};

export function CardBrowser(props: CardBrowserProps) {
  const router = useRouter();
  const navigateSection = useModuleSectionNavigation();
  const actions = useMemo<CardBrowserActions>(() => ({
    openNote: async moduleId => {
      await router.navigate({ to: "/$moduleId", params: { moduleId }, state: { returnTo: "cards" } });
    },
    study: (cardStudy, moduleId) => void router.navigate({
      to: "/review", search: { module: moduleId, cardStudy }, state: { reviewHome: reviewHomeState(router.state.location) },
    }),
    goToNotes: moduleId => void navigateSection("notes", moduleId),
  }), [router, navigateSection]);
  return <CardBrowserView {...props} actions={actions} />;
}

export function CardBrowserView({ moduleId, scope, cardIds, showAll, actions: go }: CardBrowserProps & { actions: CardBrowserActions }) {
  const { data: modules = [] } = useModules();
  const noteModule = moduleId ?? modules[0]?.id;
  const [initial] = useState(() => getCardBrowserView(scope));
  const [text, setText] = useState(initial.text);
  const [filters, setFilters] = useState(initial.filters);
  const [sort, setSort] = useState(initial.sort);
  const [descending, setDescending] = useState(initial.descending);
  const [selected, setSelected] = useState(initial.selected);
  const [focused, setFocused] = useState(initial.focused);
  const [details, setDetails] = useState(initial.details);
  const [top, setTop] = useState(initial.top);
  const [height, setHeight] = useState(INITIAL_GRID_HEIGHT);
  const [columns, setColumns] = useState(readCardColumns);
  const [removing, setRemoving] = useState<{ id: string; moduleId: string }>();
  const [editing, setEditing] = useState<{ action: EditingAction; ids: string[] }>();
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const anchor = useRef(initial.anchor);
  const scrollLeft = useRef(initial.left);
  const rangeBase = useRef<ReadonlySet<string> | undefined>(undefined);
  const restored = useRef(false);
  const appliedText = useCardSearchText(text);
  const parsed = useMemo(() => parseCardSearch(appliedText), [appliedText]);
  const query = useMemo(() => cardBrowseQuery({ filters, sort, descending }, parsed.terms, moduleId, cardIds),
    [filters, moduleId, cardIds, sort, descending, parsed]);
  const { snapshot, cards, ids, positions, failedWindow } = useBrowseCards(query, top, height, details ? focused : undefined);
  const tags = useBrowserTags(moduleId);
  const visibleColumns = useMemo(() => CARD_COLUMNS.filter(column => !columns.hidden.includes(column.id)), [columns.hidden]);
  const pending = text !== appliedText || snapshot.isPending || snapshot.isPlaceholderData;
  const actionsPending = pending || snapshot.isFetching || snapshot.isError;
  const noCards = !cardIds && snapshot.data?.scopeTotal === 0;
  const filtered = !!text || !!filters.states.length || filters.flag !== undefined || !!filters.tag;
  const now = snapshot.dataUpdatedAt || Date.now();
  const focusedCard = focused ? cards.get(focused) : undefined;
  const editingCount = editing?.ids.reduce((count, id) => count + Number(positions.has(id)), 0) ?? 0;

  useLayoutEffect(() => {
    if (pending || snapshot.isError) return;
    setSelected(current => {
      for (const id of current) {
        if (!positions.has(id)) return new Set([...current].filter(id => positions.has(id)));
      }
      return current;
    });
    setFocused(id => id && positions.has(id) ? id : undefined);
    if (anchor.current && !positions.has(anchor.current)) anchor.current = undefined;
    rangeBase.current = undefined;
  }, [pending, positions, snapshot.isError]);

  useLayoutEffect(() => {
    rememberCardBrowserView(scope, { text, filters, sort, descending, focused, anchor: anchor.current, selected, details, top, left: scrollLeft.current });
  }, [scope, text, filters, sort, descending, focused, selected, details, top]);

  useEffect(() => {
    const save = () => persistCardBrowserView(scope);
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [scope]);

  useLayoutEffect(() => {
    const grid = scroll.current;
    if (!grid || !ids.length) return;
    const resize = new ResizeObserver(() => setHeight(grid.clientHeight));
    resize.observe(grid);
    setHeight(grid.clientHeight);
    if (!restored.current) {
      grid.scrollTop = initial.top;
      grid.scrollLeft = initial.left;
      if (initial.focused && ids.includes(initial.focused)) grid.focus({ preventScroll: true });
      restored.current = true;
    }
    return () => resize.disconnect();
  }, [Boolean(ids.length), initial]);

  function setScroll(next: number) {
    if (scroll.current) scroll.current.scrollTop = next;
    setTop(next);
  }

  function updateScroll(nextTop: number, left: number) {
    setTop(nextTop);
    if (scrollLeft.current !== left) {
      scrollLeft.current = left;
      const saved = getCardBrowserView(scope);
      rememberCardBrowserView(scope, { ...saved, top: nextTop, left });
    }
  }

  function updateColumns(next: typeof columns) {
    setColumns(next);
    rememberCardColumns(next);
  }

  function clearSelection() {
    anchor.current = undefined;
    rangeBase.current = undefined;
    setSelected(new Set());
    setFocused(undefined);
  }

  function updateFilters(next: CardFilters) {
    setFilters(next);
    clearSelection();
    setScroll(0);
  }

  function updateSearch(value: string) {
    if (value === text) return;
    setText(value);
    clearSelection();
    setScroll(0);
  }

  function updateSort(column: BrowseCardSort) {
    setDescending(sort === column ? !descending : false);
    setSort(column);
    rangeBase.current = undefined;
    setScroll(0);
  }

  function resizeColumn(id: BrowseCardSort, width: number, commit: boolean) {
    const next = { ...columns, widths: { ...columns.widths, [id]: Math.round(Math.max(56, Math.min(700, width))) } };
    setColumns(next);
    if (commit) rememberCardColumns(next);
  }

  function select(index: number, extend = false, toggle = false, preserve = false) {
    const id = ids[index];
    if (pending || !id) return;
    if (extend && anchor.current !== undefined) {
      const start = positions.get(anchor.current) ?? index;
      rangeBase.current ??= toggle ? selected : new Set();
      setSelected(new Set([...rangeBase.current, ...ids.slice(Math.min(start, index), Math.max(start, index) + 1)]));
    } else if (!preserve) {
      rangeBase.current = undefined;
      anchor.current = id;
      if (toggle) {
        const next = new Set(selected);
        if (!next.delete(id)) next.add(id);
        setSelected(next);
      } else {
        setSelected(new Set([id]));
      }
    }
    setFocused(id);
  }

  function selectRow(index: number, event: MouseEvent, context = false) {
    scroll.current?.focus({ preventScroll: true });
    const toggle = event.metaKey || (event.ctrlKey && !context);
    // A plain click opens the card's details beside the list.
    if (!context && !toggle && !event.shiftKey) setDetails(true);
    select(index, !context && event.shiftKey, !context && toggle, context && selected.has(ids[index]));
  }

  async function openCard(id: string) {
    if (pending) return;
    try {
      const card = cards.get(id) ?? (await browseCards({ cardIds: [id] })).cards[0];
      if (!card) return;
      persistCardBrowserView(scope);
      setModulePage(card.moduleId, "notes");
      requestCardReveal({ moduleId: card.moduleId, cardId: card.id, caret: true });
      await go.openNote(card.moduleId, card.id);
    } catch {
      toast.error("Could not open the card’s note");
    }
  }

  async function runWrite(run: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    try { await run(); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { writing.current = false; setBusy(false); }
  }

  function reverse(redo = false, expected?: HistoryEntry) {
    return runWrite(async () => {
      const from = redo ? redoStack : undoStack;
      const to = redo ? undoStack : redoStack;
      const latest = from[from.length - 1];
      if (!latest || (expected && latest !== expected)) return;
      const token = await undoCardsInBrowser(latest.id);
      from.pop();
      if (token.changes) to.push(token);
      toast.dismiss(changeToast);
      if (token.changes < latest.changes) {
        const verb = redo ? "redone" : "undone";
        toast(token.changes ? `Available changes ${verb}` : `No changes could be ${verb}`);
      }
    });
  }

  function apply(label: (count: string) => string, edits: CardStateEdit[] | (() => Promise<CardStateEdit[]>), idsToChange = [...selected], confirm = false) {
    if ((!confirm && actionsPending) || !idsToChange.length) return;
    void runWrite(async () => {
      const changes = typeof edits === "function" ? await edits() : edits;
      let targets = idsToChange;
      if (confirm || typeof edits === "function") {
        const fresh = await snapshot.refetch({ throwOnError: true });
        const matching = new Set(fresh.data?.ids);
        targets = targets.filter(id => matching.has(id));
      }
      if (!targets.length) {
        toast("The selected cards no longer match");
        return;
      }
      const token = await editCardsInBrowser(targets, changes, redoStack.map(receipt => receipt.id));
      if (!token) return;
      redoStack.length = 0;
      undoStack.push(token);
      toast(label(cardCount(targets.length)), { id: changeToast, duration: 5000, action: { label: "Undo", onClick: () => void reverse(false, token) } });
    });
  }

  useNativeHistory({ enabled: () => !isTyping(), undo: () => reverse(), redo: () => reverse(true) }, true);
  // Leaving Cards takes its toast along, so it never covers another screen's controls.
  useEffect(() => () => { toast.dismiss(changeToast); }, []);

  useEffect(() => {
    const focusSearch = () => { search.current?.focus(); search.current?.select(); };
    const handleKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || event.defaultPrevented || event.isComposing || target.closest('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (search.current && (matchesShortcut(event, action("find.open").keys) || (!isTyping() && matchesShortcut(event, "/")))) {
        event.preventDefault();
        event.stopPropagation();
        focusSearch();
      } else if (!isTyping() && !event.altKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        event.stopPropagation();
        void reverse(event.shiftKey);
      }
    };
    window.addEventListener("keydown", handleKey, true);
    window.addEventListener(FIND_EVENT, focusSearch);
    return () => {
      window.removeEventListener("keydown", handleKey, true);
      window.removeEventListener(FIND_EVENT, focusSearch);
    };
  });

  function onFlag(flag: CardFlag) {
    apply(count => flag ? `Flagged ${count}` : `Cleared flags on ${count}`, [{ field: "flag", value: flag }]);
  }

  function runAction(command: CardAction) {
    if (actionsPending || writing.current || !selected.size) return;
    switch (command) {
      case "edit": if (focused) void openCard(focused); break;
      case "study": {
        // The queue always respects suspensions and active burials.
        persistCardBrowserView(scope);
        const cardStudy = stageCardStudy([...selected], moduleId);
        go.study(cardStudy, moduleId);
        break;
      }
      case "tags":
      case "due":
      case "forget": setEditing({ action: command, ids: [...selected] }); break;
      case "suspend": apply(count => `Suspended ${count}`, [{ field: "suspended", value: true }]); break;
      case "unsuspend": apply(count => `Unsuspended ${count}`, [{ field: "suspended", value: false }]); break;
      case "bury": apply(count => `Buried ${count} until tomorrow`, async () => [{ field: "buriedUntil", value: (await studyDay()).end }]); break;
      case "unbury": apply(count => `Unburied ${count}`, [{ field: "buriedUntil", value: null }]); break;
    }
  }

  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== scroll.current || pending || event.altKey || event.nativeEvent.isComposing) return;
    const modifier = event.metaKey || event.ctrlKey;
    const current = focused ? positions.get(focused) : undefined;
    if (modifier && !event.shiftKey && event.key.toLowerCase() === "a") {
      if (!ids.length) return;
      event.preventDefault();
      anchor.current = focused ?? ids[0];
      rangeBase.current = undefined;
      setFocused(focused ?? ids[0]);
      setSelected(new Set(ids));
      return;
    }
    if (modifier && !event.shiftKey && /^[1-7]$/.test(event.key) && selected.size) {
      event.preventDefault();
      if (!event.repeat) onFlag(Number(event.key) as CardFlag);
      return;
    }
    if (modifier) return;
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End" || key === "PageUp" || key === "PageDown") {
      if (!ids.length) return;
      event.preventDefault();
      const page = Math.max(1, Math.floor((height - HEADER_HEIGHT) / ROW_HEIGHT) - 1);
      const step = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : key === "PageDown" ? page : -page;
      const next = key === "Home" ? 0 : key === "End" ? ids.length - 1
        : Math.max(0, Math.min(ids.length - 1, current === undefined ? Math.floor(top / ROW_HEIGHT) : current + step));
      select(next, event.shiftKey);
      const rowTop = next * ROW_HEIGHT;
      const last = rowTop + ROW_HEIGHT - (height - HEADER_HEIGHT);
      if (rowTop < top) setScroll(rowTop);
      else if (last > top) setScroll(last);
    } else if (key === "Enter" && focused) {
      event.preventDefault();
      if (!event.repeat) void openCard(focused);
    } else if ((key === "@" || key === "!" || key === "-") && selected.size) {
      event.preventDefault();
      if (!event.repeat) runAction(key === "-"
        ? (focusedCard?.metadata.buriedUntil ?? 0) > Date.now() ? "unbury" : "bury"
        : focusedCard?.metadata.suspended ? "unsuspend" : "suspend");
    }
  }

  function toggleDetails() {
    if (!focused && ids.length) select(Math.min(ids.length - 1, Math.floor(top / ROW_HEIGHT)));
    setDetails(value => !value);
  }

  const restoreGridFocus = () => requestAnimationFrame(() => scroll.current?.focus({ preventScroll: true }));
  const single = selected.size === 1 ? focusedCard : undefined;
  const menuProps = {
    keys: REVIEW_CARD_KEYS,
    onRemove: single && !actionsPending ? () => setRemoving(single) : undefined,
    onAction: runAction,
    onFlag,
    onExport: isTauri() && selected.size ? () => requestCardExport({ moduleId, selected: [...selected], onClose: restoreGridFocus }) : undefined,
    flag: single?.metadata.flag,
    canSuspend: !single || !single.metadata.suspended,
    canUnsuspend: !single || single.metadata.suspended,
    canBury: !single || (single.metadata.buriedUntil ?? 0) <= now,
    canUnbury: !single || (single.metadata.buriedUntil ?? 0) > now,
    canEdit: !!focused && selected.size === 1,
    canStudy: !single || (!single.metadata.suspended && (single.metadata.buriedUntil ?? 0) <= now),
  };
  const empty = ids.length === 0 && !pending && !snapshot.isError;
  // One card, focused or selected alone, can be opened in its note.
  const editable = focusedCard && selected.size <= 1 ? focusedCard : undefined;
  // Studying first, then what changes the cards, then letting go of them.
  const actions = (selected.size > 0 || editable) && <div className="cards-selection-tools" role="group" aria-label="Selection actions">
    {selected.size > 0 && <ToolButton label="Study" side="bottom" disabled={busy || actionsPending || !menuProps.canStudy} onClick={() => runAction("study")}><Play /></ToolButton>}
    {editable && <ToolButton label="Edit in note" side="bottom" onClick={() => void openCard(editable.id)}><Pencil /></ToolButton>}
    {selected.size > 0 && <>
      <CardFlagPicker tooltip="Flag" finalFocus={scroll} value={menuProps.flag} onSelect={onFlag} disabled={busy || actionsPending} />
      <ToolButton label="Edit tags" side="bottom" disabled={busy || actionsPending} onClick={() => runAction("tags")}><Tag /></ToolButton>
      <ToolButton label={menuProps.canSuspend ? "Suspend" : "Unsuspend"} hint={formatKeys(REVIEW_CARD_KEYS.suspend)} side="bottom" disabled={busy || actionsPending}
        onClick={() => { runAction(menuProps.canSuspend ? "suspend" : "unsuspend"); restoreGridFocus(); }}>{menuProps.canSuspend ? <CirclePause /> : <CirclePlay />}</ToolButton>
      <CardActionsMenu {...menuProps} tooltip="More actions" finalFocus={scroll} keys={{ ...REVIEW_CARD_KEYS, suspend: "" }} include="secondary" canSuspend={false} canEdit={false} canUnsuspend={!!single ? false : menuProps.canUnsuspend} disabled={busy || actionsPending} />
      <ToolButton label="Clear selection" side="bottom" onClick={() => { clearSelection(); restoreGridFocus(); }}><X /></ToolButton>
    </>}
  </div>;
  const closeEditor = () => { setEditing(undefined); restoreGridFocus(); };

  return <section className="card-browser" aria-label="Cards" aria-busy={pending || busy}>
    {(!noCards || filtered) && <CardBrowserToolbar search={search} text={text} onSearch={updateSearch}
      invalid={parsed.invalid} filters={filters} onFilters={updateFilters} tags={tags}
      columns={columns} onColumns={updateColumns} details={details} toggleDetails={toggleDetails} canPreview={!!ids.length} actions={actions} />}
    <div className="cards-workspace">
      {snapshot.isError && <div className="cards-empty" role="status">
        <p>Cards could not be loaded</p><Button variant="secondary" size="sm" onClick={() => void snapshot.refetch()}>Try again</Button>
      </div>}
      {empty && (noCards ? <NoCards action={noteModule ? "Go to notes" : "New module"}
        onAction={() => { if (noteModule) go.goToNotes(noteModule); else requestApp(NEW_MODULE_EVENT); }} /> : <div className="cards-empty">
        <p>No cards match your filters</p>
        <Button variant="secondary" size="sm" onClick={() => { updateSearch(""); updateFilters({ states: [] }); }}>Clear filters</Button>
      </div>)}
      {!empty && !snapshot.isError && <ContextMenu>
        <ContextMenuTrigger className="cards-table-host" onContextMenuCapture={event => {
          if (pending || !event.target || !(event.target as Element).closest("[data-card-row]")) event.preventDefault();
        }}>
          <CardGrid scroll={scroll} columns={visibleColumns} preferences={columns} ids={ids} cards={cards}
            compact={details} selected={selected} focused={focused} sort={sort} descending={descending}
            pending={pending} now={now} onSort={updateSort} onResize={resizeColumn} onScroll={updateScroll}
            onKey={keyboard} onSelect={selectRow} onOpen={id => void openCard(id)} />
        </ContextMenuTrigger>
        <ContextMenuContent><CardActionMenuItems {...menuProps} /></ContextMenuContent>
      </ContextMenu>}
      {details && !empty && (focusedCard ? <CardPreview key={focusedCard.id} card={focusedCard} now={now} /> : <aside className="cards-preview" aria-label="Card details">
        <p className="px-4 pt-3.5 text-sm text-muted-foreground">Select a card to see its details</p>
      </aside>)}
    </div>
    {!noCards && <div ref={reserveToastBottomBar} className="cards-footer">
      <div className="cards-totals">
        <span>{snapshot.data && cardCount(snapshot.data.total)}</span>
        {cardIds && <Button size="xs" variant="pressed" onClick={showAll} aria-label="Clear imported cards filter">Imported cards <X /></Button>}
        {selected.size > 0 && <span className="cards-selected-count" aria-live="polite">{selected.size.toLocaleString()} selected</span>}
        {failedWindow && <Button size="xs" variant="secondary" onClick={() => void queryClient.refetchQueries({ queryKey: ["card-browser-rows"], type: "active" })}>Retry rows</Button>}
      </div>
    </div>}
    {removing && <RemoveFlashcardDialog card={removing} onClose={() => { setRemoving(undefined); restoreGridFocus(); }}
      onRemoved={() => snapshot.refetch()} />}
    {editing?.action === "tags" && <CardTagEditor tags={tags} count={editingCount} onClose={closeEditor}
      onApply={changes => {
        apply(count => `Updated tags on ${count}`, [{ field: "tags", value: changes }], editing.ids, true);
        closeEditor();
      }} />}
    {editing?.action === "due" && <CardSetDueDialog count={editingCount} onClose={closeEditor}
      onApply={date => {
        apply(count => `Changed due date for ${count}`, async () => {
          const setAt = Date.now();
          const dates = await cardDueTimes(date, setAt);
          return [{ field: "dueRange", value: { dates, setAt } }];
        }, editing.ids, true);
        closeEditor();
      }} />}
    {editing?.action === "forget" && <CardForgetDialog count={editingCount} onClose={closeEditor}
      onConfirm={() => {
        apply(count => `Reset ${count}`, [{ field: "resetAt", value: Date.now() }, { field: "dueOverride", value: null }], editing.ids, true);
        closeEditor();
      }} />}
  </section>;
}
