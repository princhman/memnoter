import { shownNumber } from "@/lib/heading-numbering";
import { isOnboardingModule } from "@/lib/onboarding";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { ChartColumn, ChevronDown, ChevronRight, PanelsTopLeft } from "lucide-react";
import { IMPORT_ANKI_EVENT, requestApp } from "@/lib/app-events";
import { call, capabilities } from "@/lib/backend";
import { backfillCards } from "@/lib/card-backfill";
import type { StudySelection } from "@/lib/card-state";
import { stageStudy } from "@/lib/card-study-selection";
import { createdAtCutoff, dueCountsKey, dueCountsQuery, flushCardSyncs, reviewActivityQuery, useCreatedAtCutoff, useDueCounts, type CardCounts as Counts } from "@/lib/card-sync";
import { isComposingKey, action, formatKeys } from "@/lib/shortcuts";
import { homeActivity } from "@/lib/home-activity";
import { getScheduler } from "@/lib/fsrs";
import { modulesQuery, useModules } from "@/lib/modules";
import { useParkedReview, reviewHomeState, validateParkedReview, type ReviewSearch } from "@/lib/review-resume";
import { reviewSectionsQuery, type ReviewHeading } from "@/lib/review-sections";
import { requestStudyMore, studyMoreLabel } from "@/lib/study-more";
import { registerCommand } from "@/lib/commands";
import { queryClient } from "@/lib/query-client";
import { cn } from "@/lib/utils";
import { CardCounts } from "./card-counts";
import { ActivityCalendar } from "./home-charts";
import { Button } from "./ui/button";
import { IconTooltip } from "./ui/icon-tooltip";
import { ToolButton } from "./ui/tool-button";
import { MiddleTruncate } from "./middle-truncate";
import { useModuleSectionNavigation } from "./module-section-menu";
import { useOpenStatistics } from "@/hooks/use-statistics";

const savedViews = new Map<string | undefined, { expanded: Set<string>; scroll: number }>();
const indexQuery = queryOptions({
  queryKey: ["review-home-index"],
  queryFn: async () => { await backfillCards(); await flushCardSyncs(); return true; },
});
const inventoryQuery = queryOptions({
  queryKey: [...dueCountsKey, "review-modules"],
  queryFn: () => call<[string, number][]>("review_modules", { now: Date.now() }),
  staleTime: 60_000,
  refetchInterval: 60_000,
});

export async function prepareReviewHome(moduleId?: string) {
  // Let the default scheduler load while the home reads its counts.
  void getScheduler().catch(() => {});
  const cutoff = createdAtCutoff();
  const opened = moduleId ? [moduleId] : [...(savedViews.get(moduleId)?.expanded ?? [])];
  await Promise.allSettled([
    queryClient.ensureQueryData(modulesQuery),
    validateParkedReview({ module: moduleId, today: true }),
    queryClient.fetchQuery(reviewActivityQuery),
    queryClient.ensureQueryData(indexQuery).then(() => Promise.allSettled([
      queryClient.fetchQuery(dueCountsQuery(cutoff)),
      queryClient.fetchQuery(inventoryQuery),
      ...opened.map(id => queryClient.fetchQuery(reviewSectionsQuery(id, cutoff))),
    ])),
  ]);
}

const rowClass = "flex min-h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-left text-sm hover:bg-muted disabled:hover:bg-transparent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const totalDue = (counts: Pick<Counts, "learning" | "review" | "new">) => counts.learning + counts.review + counts.new;
const dueToday = (counts: Counts) => totalDue(counts) + (counts.laterToday ? totalDue(counts.laterToday) : 0);

type StartPart = (moduleId: string, title: string, heading?: ReviewHeading, practice?: boolean) => void;

// Unfolded sections per module, kept while the app runs.
const openSections = new Map<string, Set<string>>();

// A foldable row is two halves, as in the sidebar: the row lightens on hover and
// the half under the pointer, chevron or title, takes the full highlight.
const foldRowClass = "flex min-w-0 flex-1 rounded-md hover:bg-muted/50";
const foldClass = "flex w-6 shrink-0 self-stretch items-center justify-center rounded-l-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&_svg]:size-3.5";
// The title half of a foldable row; a row without subsections is all title.
const titleHalf = (foldable: boolean) => foldable && "rounded-l-none pl-1";

function Fold({ open, label, onToggle }: { open: boolean; label: string; onToggle: () => void }) {
  return <button type="button" data-review-fold className={foldClass} aria-label={label} aria-expanded={open} onClick={onToggle}>
    {open ? <ChevronDown /> : <ChevronRight />}
  </button>;
}

function Sections({ moduleId, numbered, start }: { moduleId: string; numbered?: boolean; start: StartPart }) {
  const cutoff = useCreatedAtCutoff();
  const sections = useQuery(reviewSectionsQuery(moduleId, cutoff));
  const [open, setOpen] = useState(() => new Set(openSections.get(moduleId)));
  const toggle = (key: string) => setOpen(previous => {
    const next = new Set(previous);
    if (!next.delete(key)) next.add(key);
    openSections.set(moduleId, next);
    return next;
  });
  if (sections.isError) return <Button variant="ghost" size="sm" onClick={() => void sections.refetch()}>Retry sections</Button>;
  if (!sections.data) return null;
  if (!sections.data.length) return <p className="px-2 py-1.5 text-sm text-muted-foreground">No sections with cards</p>;
  // A section sits under the listed sections that contain it; one without cards is not listed.
  const keyOf = (path: string[]) => JSON.stringify(path);
  const listed = new Set(sections.data.map(section => keyOf(section.path)));
  const rows = sections.data.map(section => ({
    section, key: keyOf(section.path),
    parents: section.path.slice(1).map((_, at) => keyOf(section.path.slice(0, at + 1))).filter(key => listed.has(key)),
  }));
  const folds = new Set(rows.flatMap(row => row.parents.slice(-1)));
  return <ul>
    {rows.filter(row => row.parents.every(key => open.has(key))).map(({ section, key, parents }) => {
      const title = section.path[section.path.length - 1];
      const due = dueToday(section) > 0;
      const foldable = folds.has(key);
      return <li key={key} className="flex" style={{ paddingInlineStart: 16 * parents.length }}>
        <div className={foldable ? foldRowClass : "flex min-w-0 flex-1"}>
        {foldable && <Fold open={open.has(key)} label={`${open.has(key) ? "Hide" : "Show"} sections in ${title}`} onToggle={() => toggle(key)} />}
        <button type="button" data-review-row className={cn(rowClass, titleHalf(foldable), !due && "text-muted-foreground")} disabled={!due && !section.practice}
          onClick={() => start(moduleId, title, section, !due)}>
          {shownNumber(section, numbered) && <span className="shrink-0 text-xs tabular-nums">{shownNumber(section, numbered)}</span>}
          {section.titleHtml
            ? <span className="min-w-0 flex-1 truncate [&_.katex]:text-[1em]" dangerouslySetInnerHTML={{ __html: section.titleHtml }} />
            : <span className="min-w-0 flex-1"><MiddleTruncate text={title} /></span>}
          {due ? <CardCounts counts={section} className="shrink-0 text-xs" /> : section.practice > 0 && <span className="shrink-0 text-xs">Practice</span>}
        </button>
        </div>
      </li>;
    })}
  </ul>;
}

/** What the home page's controls do; a host without a screen leaves it out and the control is hidden. */
export interface ReviewHomeActions {
  start: (search: ReviewSearch) => void;
  openCards?: () => void;
  openStatistics?: () => void;
  studyMore?: (moduleId?: string) => void;
}

export function ReviewHome({ moduleId }: { moduleId?: string }) {
  const router = useRouter();
  const navigateSection = useModuleSectionNavigation();
  const openStatistics = useOpenStatistics();
  const actions = useMemo<ReviewHomeActions>(() => ({
    start: search => void router.navigate({
      to: "/review",
      search,
      state: { reviewHome: reviewHomeState(router.state.location) },
      replace: isOnboardingModule(search.module),
    }),
    openCards: () => void navigateSection("cards", moduleId),
    openStatistics: () => void openStatistics(),
    studyMore: requestStudyMore,
  }), [router, navigateSection, openStatistics, moduleId]);
  return <ReviewHomeView moduleId={moduleId} actions={actions} />;
}

/** `inlineHeader` puts the header controls above the page, for a host without a
 * page header: on iPad, one full-width button to start today's review. */
export function ReviewHomeView({ moduleId, actions, inlineHeader }: { moduleId?: string; actions: ReviewHomeActions; inlineHeader?: boolean }) {
  const { data: modules = [], isPending: loadingModules } = useModules();
  const [expanded, setExpanded] = useState(() => new Set(savedViews.get(moduleId)?.expanded));
  const home = useRef<HTMLDivElement>(null);
  const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
  const countsId = useId();
  useLayoutEffect(() => setHeaderActions(document.getElementById("page-actions-slot")), []);
  const restoredScroll = useRef(savedViews.get(moduleId)?.scroll ?? 0);
  const index = useQuery(indexQuery);
  const due = useDueCounts(index.isSuccess);
  const inventory = useQuery({ ...inventoryQuery, enabled: index.isSuccess });
  const history = useQuery(reviewActivityQuery);
  const names = useMemo(() => new Map(modules.map(module => [module.id, module.name || "Untitled module"])), [modules]);
  const today = useMemo(() => due.studyDate ? new Date(due.studyDate + "T00:00:00") : new Date(), [due.studyDate]);
  const days = useMemo(() => homeActivity((history.data ?? []).filter(row => names.has(row.moduleId)), today, moduleId), [history.data, names, today, moduleId]);
  const scopes = new Map(inventory.data ?? []);
  const counts = moduleId ? due.forModule(moduleId) : due.total;
  const limited = due.limitFor(moduleId);
  const hasCards = moduleId ? scopes.has(moduleId) : scopes.size > 0;
  const resume = !!useParkedReview({ module: moduleId, today: true });
  const ready = index.isSuccess && inventory.isSuccess && !due.isError && !due.isPending && !history.isPending && !loadingModules;
  const buttonLabel = resume ? "Resume today’s review" : "Review today’s cards";
  const canStart = ready && (resume || dueToday(counts) > 0);
  const startSession = actions.start;
  const startToday = useCallback(() => { if (canStart) startSession({ module: moduleId, today: true }); }, [canStart, moduleId, startSession]);
  useEffect(() => {
    if (canStart) return registerCommand({ ...action("review.today"), run: startToday });
  }, [canStart, startToday]);

  const startPart: StartPart = (module, title, heading, practice) => {
    if (practice) {
      const selection: StudySelection = { section: heading?.path };
      const cardStudy = stageStudy({ moduleId: module, selection }, `Practice ${title}`);
      startSession({ module, cardStudy });
    } else {
      startSession({ module, part: true, section: heading?.path, heading: heading?.id ?? undefined });
    }
  };

  useLayoutEffect(() => {
    const main = home.current?.closest("main");
    if (!main) return;
    home.current?.focus({ preventScroll: true });
    const saveScroll = () => {
      const saved = savedViews.get(moduleId);
      if (saved) saved.scroll = main.scrollTop;
    };
    main.addEventListener("scroll", saveScroll);
    return () => main.removeEventListener("scroll", saveScroll);
  }, [moduleId]);

  useLayoutEffect(() => {
    savedViews.set(moduleId, { expanded, scroll: savedViews.get(moduleId)?.scroll ?? restoredScroll.current });
  }, [moduleId, expanded]);

  useLayoutEffect(() => {
    const main = home.current?.closest("main");
    if (!main || !restoredScroll.current || !ready) return;
    const restore = () => {
      if (!restoredScroll.current) return;
      main.scrollTop = restoredScroll.current;
      if (main.scrollTop === restoredScroll.current) restoredScroll.current = 0;
    };
    restore();
    if (!restoredScroll.current || !home.current) return;
    const observer = new ResizeObserver(restore);
    observer.observe(home.current);
    return () => observer.disconnect();
  }, [ready]);

  useEffect(() => {
    if (!canStart) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isComposingKey(event)
        || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || (event.key !== " " && event.key !== "Enter")
        || (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, [contenteditable], [role=menu], [role=dialog]"))
        || document.querySelector("[role=dialog][data-open], [role=menu][data-open]")) return;
      event.preventDefault();
      startToday();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [canStart, startToday]);

  const { openCards, openStatistics, studyMore } = actions;
  // The calendar keeps its compact layout when there is no Statistics button.
  const statisticsButton = openStatistics && <Button size="sm" variant="ghost" className="px-2" onClick={openStatistics}>
    <ChartColumn />Statistics
  </Button>;
  // Without a page header, Cards sits beside Statistics.
  const cardsButton = inlineHeader && openCards && <Button size="sm" variant="ghost" className="px-2" onClick={openCards}>
    <PanelsTopLeft />Cards
  </Button>;
  const showStatistics = cardsButton ? <div className="flex items-center gap-1">{cardsButton}{statisticsButton}</div>
    : statisticsButton || <span />;
  const needsStudyMore = ready && hasCards && !canStart;
  const hasError = index.isError || inventory.isError || due.isError;

  const touchHeader = <div className="grid gap-2">
    {canStart && <Button variant="secondary" className="h-12 w-full justify-between rounded-lg px-4 text-base" aria-describedby={countsId} onClick={startToday}>
      {buttonLabel}
      <CardCounts id={countsId} counts={counts} className="text-sm font-normal" />
    </Button>}
    {needsStudyMore && <p className="text-center text-sm text-muted-foreground">
      {limited?.new || limited?.review ? "Daily limit reached" : "No cards due"}
    </p>}
  </div>;

  return <div ref={home} tabIndex={-1} className="mx-auto w-full max-w-(--page-width) space-y-7 outline-hidden">
    {inlineHeader ? touchHeader : headerActions && createPortal(
      <div className="flex shrink-0 items-center gap-2">
        {needsStudyMore && <span className="whitespace-nowrap text-xs text-muted-foreground">
          {limited?.new || limited?.review ? "Daily limit reached" : "No cards due"}
        </span>}
        {openCards && <ToolButton label="Cards" hint={formatKeys(action("navigation.cards").keys)}
          side="bottom" onClick={openCards}>
          <PanelsTopLeft aria-hidden="true" />
        </ToolButton>}
        {canStart && <IconTooltip label={buttonLabel} hint={formatKeys(action("review.today").keys)} side="bottom">
          <Button size="xs" variant="secondary" className="gap-2" aria-label={buttonLabel} aria-describedby={countsId} onClick={startToday}>
            {resume ? "Resume today’s" : "Review today’s"}
            <CardCounts id={countsId} counts={counts} className="font-normal" />
          </Button>
        </IconTooltip>}
        {needsStudyMore && studyMore && <Button size="xs" variant="secondary" onClick={() => studyMore(moduleId)}>{studyMoreLabel}</Button>}
      </div>, headerActions)}
    {ready && (days.size > 0
      ? <ActivityCalendar days={days} today={today} names={names} action={showStatistics} />
      : (statisticsButton || cardsButton) && <div className="flex justify-end">{showStatistics}</div>)}
    {ready && !hasCards && !resume && <div className="grid min-h-[min(60dvh,30rem)] content-center justify-items-center gap-3">
      <h1 className="text-base font-medium">No cards yet</h1>
      {capabilities.folderImport && <Button onClick={() => requestApp(IMPORT_ANKI_EVENT)}>Import cards</Button>}
    </div>}
    {ready && hasCards && <section className="space-y-2" aria-labelledby="review-one-part">
      <h2 id="review-one-part" className="text-base font-semibold">Review one part</h2>
      {moduleId ? <Sections moduleId={moduleId} numbered={modules.find(module => module.id === moduleId)?.heading_numbering} start={startPart} />
        : <ul>{modules.filter(module => scopes.has(module.id)).map(module => {
          const open = expanded.has(module.id);
          const title = names.get(module.id) ?? "Untitled module";
          const moduleCounts = due.forModule(module.id);
          const hasDue = dueToday(moduleCounts) > 0;
          const practice = (scopes.get(module.id) ?? 0) > 0;
          return <li key={module.id}>
            <div className={foldRowClass}>
              <Fold open={open} label={`${open ? "Hide" : "Show"} sections for ${title}`}
                onToggle={() => setExpanded(previous => {
                  const next = new Set(previous);
                  if (next.has(module.id)) next.delete(module.id);
                  else next.add(module.id);
                  return next;
                })} />
              <button type="button" data-review-row className={cn(rowClass, titleHalf(true), !hasDue && "text-muted-foreground")} disabled={!hasDue && !practice}
                onClick={() => startPart(module.id, title, undefined, !hasDue)}>
                <span className="min-w-0 flex-1"><MiddleTruncate text={title} /></span>
                {hasDue ? <CardCounts counts={moduleCounts} className="shrink-0 text-xs" />
                  : practice && <span className="shrink-0 text-xs">Practice</span>}
              </button>
            </div>
            {open && <div className="pl-4"><Sections moduleId={module.id} numbered={module.heading_numbering} start={startPart} /></div>}
          </li>;
        })}</ul>}
    </section>}
    {hasError && <div role="alert" className="flex items-center gap-2 text-sm text-muted-foreground">
      Couldn’t load review. <Button size="sm" variant="ghost" onClick={() => { void index.refetch(); void inventory.refetch(); void due.refetch(); }}>Retry</Button>
    </div>}
  </div>;
}
