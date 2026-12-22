import { MiddleTruncate } from "@/components/middle-truncate";
import { Kbd } from "@/components/ui/kbd";
import { useEffect, useRef, useState } from "react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { ReviewStatus, UnindexedNotes } from "@/components/review-status";
import { Button } from "@/components/ui/button";
import { CardFace } from "@/components/card-face";
import { ReviewControls } from "@/components/review-controls";
import { createdAtCutoff, flushCardSyncs } from "@/lib/card-sync";
import { GRADES } from "@/lib/fsrs";
import { setModulePage } from "@/lib/store";
import { requestCardReveal } from "@/lib/card-reveal";
import { useNativeHistory } from "@/lib/native-history";
import { reviewActionsStore } from "@/lib/review-actions";
import { useReviewSession } from "@/lib/use-review-session";
import { clearParkedReview, parkedReview, parkReview } from "@/lib/review-resume";

import { cardStudySource } from "@/lib/card-study-selection";

type ReviewSearch = { module?: string; cardStudy?: string };

export const Route = createFileRoute("/review")({
  validateSearch: (search: Record<string, unknown>): ReviewSearch => ({
    module: typeof search.module === "string" ? search.module : undefined,
    cardStudy: typeof search.cardStudy === "string" ? search.cardStudy : undefined,
  }),
  beforeLoad: async ({ search }) => {
    await flushCardSyncs();
    // Reload a resumed review first, so it never shows the card as it was before the edit.
    const session = parkedReview(search);
    const source = search.cardStudy ? cardStudySource(search.cardStudy) : { moduleId: search.module };
    if (session && source) await session.loadSource(source, createdAtCutoff());
  },
  component: Review,
});

// Fields, such as the command palette's search, keep their own undo.
function isTypingInField() {
  return !!(document.activeElement as HTMLElement | null)?.closest?.(
    "input, textarea, [contenteditable='true']",
  );
}

function Review() {
  const { module: moduleId, cardStudy } = Route.useSearch();
  const selection = cardStudySource(cardStudy);
  const router = useRouter();
  const [resumed] = useState(() => parkedReview({ module: moduleId, cardStudy }));
  useEffect(() => clearParkedReview(), []);
  const { session, queue, card, cardReady, skipped, loading, busy, now, revealed, reviewed, error, unindexed, preview,
    nextDueAt, canShowNow, counts, currentKind, canUndo, canRedo } = useReviewSession(moduleId, !cardStudy || !!selection, selection, resumed);
  const { reveal, rate, undo, redo, showNow } = session;
  const source = card ? [...(moduleId ? [] : [card.moduleName || "Untitled module"]), ...card.section] : [];

  const actions = useRef({ undo, redo });
  actions.current = { undo, redo };
  useEffect(() => {
    reviewActionsStore.setState(() => ({
      counts,
      current: currentKind,
      canUndo,
      canRedo,
      undo: () => void undo(),
      redo: () => void redo(),
      edit: card
        ? () => {
            setModulePage(card.moduleId, "notes");
            requestCardReveal({ moduleId: card.moduleId, cardId: card.id });
            void router.navigate({ to: "/$moduleId", params: { moduleId: card.moduleId } });
          }
        : null,
      // Statistics is a view of this review: going back picks it up.
      statistics: () => {
        parkReview(session, { module: moduleId, cardStudy });
        void router.navigate({ to: "/statistics", search: moduleId ? { module: moduleId } : {}, state: { returnTo: "review" } });
      },
    }));
  }, [counts, currentKind, canUndo, canRedo, undo, redo, card, router, session, moduleId, cardStudy]);
  useEffect(() => () => reviewActionsStore.setState(() => null), []);

  // The app menu's Undo and Redo, and ⌘Z and ⌘⇧Z, act on grades here.
  useNativeHistory({
    enabled: () => !isTypingInField(),
    undo: () => actions.current.undo(),
    redo: () => actions.current.redo(),
  }, true);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      // Typing in the command palette or another field is not reviewing.
      if (target?.closest("input, textarea, [contenteditable='true'], [role='dialog']")) return;
      // A focused button handles Space and Enter itself.
      const onButton = target?.closest("button");
      if ((event.key === " " || event.key === "Enter") && !onButton) {
        event.preventDefault();
        if (!card && canShowNow) showNow();
        else if (!revealed) reveal();
        return;
      }
      const grade = GRADES.find(({ key }) => key === event.key);
      if (grade && revealed) {
        event.preventDefault();
        void rate(grade.rating);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [reveal, rate, revealed, card, nextDueAt, canShowNow, showNow]);


  if (cardStudy && !selection) return <p className="text-center text-sm text-muted-foreground">This study selection has expired.</p>;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 pb-2 pt-2 sm:pt-8">
      <div className="flex flex-col gap-5">
        {unindexed.length > 0 && (
          <UnindexedNotes notes={unindexed} onOpen={moduleId => {
            setModulePage(moduleId, "notes");
            void router.navigate({ to: "/$moduleId", params: { moduleId } });
          }} />
        )}
        {error && (
          <div className="grid justify-items-center gap-2 text-center">
            <p role="alert" className="min-w-0 text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>
            {queue === null && <Button variant="secondary" onClick={session.refresh}>Retry</Button>}
          </div>
        )}
        {!card && (loading || queue === null) && !error && (
          <p role="status" className="text-center text-muted-foreground">Loading cards…</p>
        )}
        {queue !== null && !card && !loading && (nextDueAt !== null || (!error && skipped === 0)) && (
          <ReviewStatus nextDueAt={nextDueAt} now={now} reviewed={reviewed} incomplete={unindexed.length > 0}>
            <Button variant="secondary" className="mt-2" disabled={!canShowNow} onClick={() => showNow()}>
              Show now
              <Kbd>Space</Kbd>
            </Button>
          </ReviewStatus>
        )}
        {!card && skipped > 0 && (
          <Button variant="secondary" onClick={session.retrySkipped}>Retry skipped cards ({skipped})</Button>
        )}
        {card && (
          <section className="min-w-0 py-7 sm:py-8" aria-label="Review card">
            {/* Where the card is written. */}
            {source.length > 0 && (
              <p className="mb-8 text-xs text-muted-foreground"><MiddleTruncate text={source.join(" / ")} /></p>
            )}
            <CardFace
              // A card graded and shown again starts with its clozes hidden.
              key={`${card.id}:${card.reps}`}
              reviewAudio
              kind={card.kind}
              front={card.front}
              back={card.back}
              onImageReady={ready => session.setImageReady(card, ready)}
              revealed={revealed} revealedSteps={session.getSnapshot().revealedSteps}
            />
          </section>
        )}
      </div>

      {card && !cardReady && <Button variant="secondary" disabled={loading || busy} onClick={session.skipImage}>Skip this card</Button>}
      {card && cardReady && (
        <ReviewControls gradingDisabled={busy || loading} revealed={revealed} preview={preview} now={now} onReveal={reveal} onRate={rating => void rate(rating)} />
      )}
    </div>
  );
}
