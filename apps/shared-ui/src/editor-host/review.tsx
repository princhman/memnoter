import { isWriteAdmitted, registerFlusher } from "../lib/write-lifecycle";
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReviewStatus, UnindexedNotes } from "../components/review-status";
import { CardFace } from "../components/card-face";
import { Button } from "../components/ui/button";
import { formatInterval, GRADES } from "../lib/fsrs";
import { postNativeEvent } from "../lib/backend";
import { syncedFileArrived } from "../lib/sync/file-requests";
import { dueCountsKey, useDueCounts } from "../lib/card-sync";
import { useReviewSession } from "../lib/use-review-session";
import { reviewCountsLabel } from "../lib/review-palette";
import { queryClient } from "../lib/query-client";
import { BRIDGE_VERSION, type ReviewApi } from "./protocol";
import "../App.css";
import "./review.css";
import "./theme";
import "./controls.css";
import "katex/dist/katex.min.css";

function ReviewHost() {
  const [scope, setScope] = useState<string | undefined>();
  const state = useReviewSession(scope, false);
  const { session, cutoff, card, revealed, preview, now, counts } = state;
  const scopeRef = useRef<string | null | undefined>(undefined);
  const cutoffRef = useRef(cutoff);
  cutoffRef.current = cutoff;
  useEffect(() => {
    if (scopeRef.current !== undefined) void session.load(scopeRef.current ?? undefined, cutoff);
  }, [session, cutoff, state.day]);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return registerFlusher("live-review", async () => {
      if (session.getSnapshot().busy || session.getSnapshot().loading) {
        await new Promise<void>(resolve => {
          const stop = session.subscribe(() => {
            if (!session.getSnapshot().busy && !session.getSnapshot().loading) { stop(); resolve(); }
          });
        });
      }
      if (session.getSnapshot().error) throw new Error(session.getSnapshot().error!);
    });
  }, [session]);
  useEffect(() => {
    const api: ReviewApi = {
      load: async scope => {
        scopeRef.current = scope;
        setScope(scope ?? undefined);
        void queryClient.invalidateQueries({ queryKey: dueCountsKey });
        await session.load(scope ?? undefined, cutoffRef.current);
      },
      fileArrived: syncedFileArrived,
      reveal: session.reveal, showNow: session.showNow,
      rate: async grade => { await session.rate(grade); },
      undo: () => session.undo(), redo: session.redo,
    };
    if (import.meta.env.DEV) {
      for (const method of ["rate", "undo", "redo", "reveal", "showNow"] as const) {
        const action = api[method] as (...args: never[]) => unknown;
        Object.assign(api, { [method]: (...args: never[]) => isWriteAdmitted() ? action(...args) : Promise.resolve() });
      }
    }
    window.memnoterReview = api;
    postNativeEvent("ready", { protocolVersion: BRIDGE_VERSION });
  }, [session]);
  useEffect(() => {
    const empty = { new: 0, learning: 0, review: 0 };
    const label = reviewCountsLabel(counts ?? empty, state.currentKind);
    postNativeEvent('reviewState', {
      counts: counts ?? empty, laterToday: counts?.laterToday ?? empty, countsLabel: label,
      currentKind: state.currentKind, intervals: preview ? GRADES.map(({ rating }) => formatInterval(preview[rating] - now)) : [],
      canUndo: state.canUndo, canRedo: state.canRedo, revealed, busy: state.busy,
      hasCard: !!card, cardReady: state.cardReady, canShowNow: state.canShowNow, loading: state.loading, reviewed: state.reviewed,
      moduleId: card?.moduleId ?? null, cardId: card?.id ?? null, error: state.error,
    });
  }, [state, card, counts, now, preview, revealed]);
  const due = useDueCounts(state.queue !== null && !card && !state.loading && state.nextDueAt === null);
  const source = card ? [...(scope ? [] : [card.moduleName || "Untitled module"]), ...card.section] : [];
  return <main key={card ? `${card.id}:${card.reps}` : 'waiting'} className="review-scroll-container p-4 sm:p-8 [overflow-wrap:anywhere]">
    {state.error && <div className="mb-5 grid justify-items-center gap-2 text-center">
      <p role="alert" className="text-sm text-destructive">{state.error}</p>
      {state.queue === null && <Button variant="secondary" className="min-h-11" onClick={session.refresh}>Retry</Button>}
    </div>}
    {state.unindexed.length > 0 && (
      <div className="mb-5">
        <UnindexedNotes notes={state.unindexed} onOpen={moduleId => postNativeEvent("openModule", { moduleId })} />
      </div>
    )}
    {card ? <>
      {source.length > 0 && <p className="mb-8 text-xs text-muted-foreground">{source.join(" / ")}</p>}
      <CardFace reviewAudio kind={card.kind} front={card.front} back={card.back} revealed={revealed} revealedSteps={state.revealedSteps} onImageReady={ready => session.setImageReady(card, ready)} />
      {!state.cardReady && <Button variant="secondary" className="mt-5 min-h-11 w-full" disabled={state.loading || state.busy} onClick={session.skipImage}>Skip this card</Button>}
    </>
      : (state.loading || state.queue === null) && !state.error ? <p role="status" className="text-center text-muted-foreground">Loading cards…</p>
      : state.queue === null || state.loading || (state.nextDueAt === null && (state.skipped > 0 || state.error || due.isPending)) ? null
      : <ReviewStatus held={!state.canShowNow} nextDueAt={state.nextDueAt} now={now} reviewed={state.reviewed} incomplete={state.unindexed.length > 0} dailyLimit={due.limitFor(scope)} />}
    {!card && state.skipped > 0 && <Button className="mt-5 min-h-11 w-full" variant="secondary" onClick={session.retrySkipped}>Retry skipped cards ({state.skipped})</Button>}
  </main>;
}
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><ReviewHost /></QueryClientProvider>);
