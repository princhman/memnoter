import { isWriteAdmitted, registerFlusher } from "../lib/write-lifecycle";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReviewStatus, StudyFinished, UnindexedNotes } from "../components/review-status";
import { ReviewHomeView, type ReviewHomeActions } from "../components/review-home";
import { StatisticsView, type StatisticsSearch } from "../components/statistics";
import { ReviewCards } from "./review-cards";
import { CardFace } from "../components/card-face";
import { Button } from "../components/ui/button";
import { formatInterval, GRADES } from "../lib/fsrs";
import { PERIODS } from "../lib/statistics";
import { postNativeEvent } from "../lib/backend";
import { syncedFileArrived } from "../lib/sync/file-requests";
import { createdAtCutoff, dueCountsKey, reviewActivityQuery, useDueCounts } from "../lib/card-sync";
import { reviewDay, useReviewSession, type PreparedReview } from "../lib/use-review-session";
import { ReviewSession } from "../lib/review-session";
import { reviewSource } from "../lib/card-study-selection";
import { appStore } from "../lib/store";
import type { ReviewSource } from "../lib/card-state";
import { reviewCountsLabel } from "../lib/review-palette";
import { queryClient } from "../lib/query-client";
import { BRIDGE_VERSION, type ReviewApi } from "./protocol";
import "../App.css";
import "./review.css";
import "./theme";
import "./controls.css";
import "katex/dist/katex.min.css";

type Study = PreparedReview & { key: number; scope: string | null };
let studies = 0;
const emptyCounts = { new: 0, learning: 0, review: 0 };
const periods = PERIODS.map(({ id, name }) => ({ id, name }));

function startStudy(source: ReviewSource, scope: string | null): Study {
  const session = new ReviewSession();
  session.setLearnAhead(appStore.state.learnAhead);
  const cutoff = createdAtCutoff();
  void session.loadSource(source, cutoff);
  return { session, source, cutoff, day: reviewDay(), key: ++studies, scope };
}

function refreshHome() {
  void queryClient.invalidateQueries({ queryKey: dueCountsKey });
  void queryClient.invalidateQueries({ queryKey: reviewActivityQuery.queryKey });
}

// Review home until a study starts; native asks for home with showHome and
// for a whole-scope study with load.
function ReviewHost() {
  const [scope, setScope] = useState<string | null | undefined>();
  const [study, setStudy] = useState<Study | null>(null);
  // Statistics open over the home page, which they return to.
  const [statistics, setStatistics] = useState<StatisticsSearch | null>(null);
  // So does the card browser.
  const [cards, setCards] = useState(false);
  const studyRef = useRef(study);
  studyRef.current = study;
  const home = useCallback(() => { refreshHome(); setStudy(null); setStatistics(null); setCards(false); }, []);
  const actions = useMemo<ReviewHomeActions>(() => ({
    start: search => {
      const source = reviewSource(search);
      if (source) { setStatistics(null); setCards(false); setStudy(startStudy(source, scope ?? null)); }
    },
    openStatistics: () => setStatistics({ module: scope ?? undefined }),
    // Cards opens from the native bar, so the page has no Cards button.
  }), [scope]);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return registerFlusher("live-review", async () => {
      const session = studyRef.current?.session;
      if (!session) return;
      if (session.getSnapshot().busy || session.getSnapshot().loading) {
        await new Promise<void>(resolve => {
          const stop = session.subscribe(() => {
            if (!session.getSnapshot().busy && !session.getSnapshot().loading) { stop(); resolve(); }
          });
        });
      }
      if (session.getSnapshot().error) throw new Error(session.getSnapshot().error!);
    });
  }, []);
  useEffect(() => {
    const session = () => studyRef.current?.session;
    const api: ReviewApi = {
      load: async next => {
        setScope(next);
        void queryClient.invalidateQueries({ queryKey: dueCountsKey });
        const current = studyRef.current;
        // The same scope reloads the open study, keeping its part and history.
        if (current?.source && current.scope === next) {
          await current.session.loadSource(current.source, createdAtCutoff());
          return;
        }
        const started = startStudy({ moduleId: next ?? undefined }, next);
        studyRef.current = started;
        setStudy(started);
        await started.session.loadSource(started.source!, started.cutoff);
      },
      showHome: async next => {
        setScope(next);
        studyRef.current = null;
        home();
      },
      openCards: () => { setStatistics(null); setCards(true); },
      setStatisticsPeriod: period => {
        const match = PERIODS.find(item => item.id === period);
        setStatistics(current => current && { ...current, period: match?.id });
      },
      fileArrived: syncedFileArrived,
      reveal: () => session()?.reveal(), showNow: () => session()?.showNow(),
      rate: async grade => { await session()?.rate(grade); },
      undo: async () => { await session()?.undo(); }, redo: async () => { await session()?.redo(); },
    };
    if (import.meta.env.DEV) {
      for (const method of ["rate", "undo", "redo", "reveal", "showNow"] as const) {
        const action = api[method] as (...args: never[]) => unknown;
        Object.assign(api, { [method]: (...args: never[]) => isWriteAdmitted() ? action(...args) : Promise.resolve() });
      }
    }
    window.memnoterReview = api;
    postNativeEvent("ready", { protocolVersion: BRIDGE_VERSION });
  }, [home]);
  useEffect(() => {
    if (study || scope === undefined) return;
    postNativeEvent("reviewState", {
      home: true, statistics: !!statistics, cards, period: statistics?.period ?? PERIODS[0].id, periods,
      counts: emptyCounts, laterToday: emptyCounts, countsLabel: reviewCountsLabel(emptyCounts, null),
      currentKind: null, intervals: [], canUndo: false, canRedo: false, revealed: false, busy: false,
      hasCard: false, cardReady: false, canShowNow: false, loading: false, reviewed: 0,
      moduleId: null, cardId: null, error: null,
    });
  }, [study, scope, statistics, cards]);
  if (study) return <StudyHost key={study.key} prepared={study} onLeave={home} />;
  if (scope === undefined) return null;
  if (cards) return <ReviewCards moduleId={scope ?? undefined}
    study={(cardStudy, module) => actions.start({ module, cardStudy })} />;
  if (statistics) return <main className="review-scroll-container review-touch p-4 sm:p-8">
    {/* Native shows back and the period menu in its bar. */}
    <StatisticsView search={statistics} update={next => setStatistics(current => ({ ...current, ...next }))} nativePeriod
      openNotes={moduleId => { if (moduleId) postNativeEvent("openModule", { moduleId }); }}
      startReviewing={() => setStatistics(null)} />
  </main>;
  return <main key={scope ?? ""} className="review-scroll-container review-touch p-4 sm:p-8 [overflow-wrap:anywhere]">
    <ReviewHomeView moduleId={scope ?? undefined} actions={actions} inlineHeader />
  </main>;
}

function StudyHost({ prepared, onLeave }: { prepared: Study; onLeave: () => void }) {
  const scope = prepared.scope ?? undefined;
  const selection = prepared.source?.selection;
  const state = useReviewSession(prepared);
  const { session, card, revealed, preview, now, counts } = state;
  useEffect(() => {
    const label = reviewCountsLabel(counts ?? emptyCounts, state.currentKind);
    postNativeEvent('reviewState', {
      home: false, statistics: false, cards: false, period: PERIODS[0].id, periods: [], counts: counts ?? emptyCounts, laterToday: counts?.laterToday ?? emptyCounts, countsLabel: label,
      currentKind: state.currentKind, intervals: preview ? GRADES.map(({ rating }) => formatInterval(preview[rating] - now)) : [],
      canUndo: state.canUndo, canRedo: state.canRedo, revealed, busy: state.busy,
      hasCard: !!card, cardReady: state.cardReady, canShowNow: state.canShowNow, loading: state.loading, reviewed: state.reviewed,
      moduleId: card?.moduleId ?? null, cardId: card?.id ?? null, error: state.error,
    });
  }, [state, card, counts, now, preview, revealed]);
  const due = useDueCounts(state.queue !== null && !card && !state.loading && state.nextDueAt === null);
  const source = card ? [...(scope ? [] : [card.moduleName || "Untitled module"]), ...card.section] : [];
  const leave = <Button variant="secondary" className="min-h-11" onClick={onLeave}>Return to review</Button>;
  return <main key={card ? `${card.id}:${card.reps}` : 'waiting'} className="review-scroll-container p-4 sm:p-8 [overflow-wrap:anywhere]">
    {state.error && <div className="mb-5 grid justify-items-center gap-2 text-center">
      <p role="alert" className="text-sm text-destructive">{state.error}</p>
      {state.queue === null && <Button variant="secondary" className="min-h-11" onClick={session.refresh}>Retry</Button>}
    </div>}
    {!selection && state.unindexed.length > 0 && (
      <div className="mb-5">
        <UnindexedNotes notes={state.unindexed} onOpen={moduleId => postNativeEvent("openModule", { moduleId })} />
      </div>
    )}
    {card ? <>
      {source.length > 0 && <p className="mb-8 text-sm text-muted-foreground">{source.join(" / ")}</p>}
      <CardFace reviewAudio kind={card.kind} front={card.front} back={card.back} revealed={revealed} revealedSteps={state.revealedSteps} onImageReady={ready => session.setImageReady(card, ready)} />
      {!state.cardReady && <Button variant="secondary" className="mt-5 min-h-11 w-full" disabled={state.loading || state.busy} onClick={session.skipImage}>Skip this card</Button>}
    </>
      : (state.loading || state.queue === null) && !state.error ? <p role="status" className="text-center text-muted-foreground">Loading cards…</p>
      : state.queue === null || state.loading || (state.nextDueAt === null && (state.skipped > 0 || state.error || due.isPending)) ? null
      : selection ? <StudyFinished reviewed={state.reviewed} onLeave={onLeave} />
      : <ReviewStatus held={!state.canShowNow} nextDueAt={state.nextDueAt} now={now} reviewed={state.reviewed} incomplete={state.unindexed.length > 0} dailyLimit={due.limitFor(scope)}>
        {leave}
      </ReviewStatus>}
    {!card && state.skipped > 0 && <Button className="mt-5 min-h-11 w-full" variant="secondary" onClick={session.retrySkipped}>Retry skipped cards ({state.skipped})</Button>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><ReviewHost /></QueryClientProvider>);
