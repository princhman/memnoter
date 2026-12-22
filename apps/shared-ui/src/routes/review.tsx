import { MiddleTruncate } from "@/components/middle-truncate";
import { Kbd } from "@/components/ui/kbd";
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { NoCards, ReviewStatus, StudyFinished, UnindexedNotes } from "@/components/review-status";
import { Button } from "@/components/ui/button";
import { CardFace } from "@/components/card-face";
import { ReviewControls } from "@/components/review-controls";
import { createdAtCutoff, dueCountsKey, flushCardSyncs, useDueCounts } from "@/lib/card-sync";
import { GRADES } from "@/lib/fsrs";
import { setModulePage } from "@/lib/store";
import { requestCardReveal } from "@/lib/card-reveal";
import { useNativeHistory } from "@/lib/native-history";
import { reviewActionsStore } from "@/lib/review-actions";
import { useReviewSession } from "@/lib/use-review-session";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { capabilities, call, isTauri } from "@/lib/backend";
import { IMPORT_ANKI_EVENT, requestApp } from "@/lib/app-events";
import { focusedByTab } from "@/lib/input-modality";
import { clearParkedReview, parkedReview, parkReview } from "@/lib/review-resume";
import { action, formatKeys } from "@/lib/shortcuts";
import type { Module } from "@/lib/types";
import { PencilLine } from "lucide-react";

import { requestStudyMore, studyMoreLabel } from "@/lib/study-more";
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
  component: () => {
    const { cardStudy } = Route.useSearch();
    return <Review key={cardStudy ?? "ordinary"} />;
  },
});

async function hasCards(moduleId: string | undefined) {
  const ids = moduleId ? [moduleId] : (await call<Module[]>("modules")).map(module => module.id);
  for (const id of ids) {
    if ((await call<unknown[]>("card_schedules", { moduleId: id })).length) return true;
  }
  return false;
}

// Keys typed here belong to the field, dialog or menu, not to the review.
const OWN_KEYS = "input, textarea, [contenteditable='true'], [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";

// Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y, where no app menu delivers them.
function historyKey(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey)) return null;
  // Other alphabets report their own letter for the same key.
  const key = /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : event.code.replace("Key", "").toLowerCase();
  if (key === "z") return event.shiftKey ? "redo" : "undo";
  return key === "y" && !event.shiftKey && event.ctrlKey ? "redo" : null;
}

// Fields, such as the command palette's search, keep their own undo.
function isTypingInField() {
  return !!document.activeElement?.closest(OWN_KEYS);
}

function Review() {
  const { module: moduleId, cardStudy } = Route.useSearch();
  const selection = cardStudySource(cardStudy);
  const router = useRouter();
  const [resumed] = useState(() => parkedReview({ module: moduleId, cardStudy }));
  useEffect(() => clearParkedReview(), []);
  const { session, queue, card, cardReady, skipped, loading, busy, now, revealed, reviewed, error, unindexed, preview,
    nextDueAt, canShowNow, counts, selectionRemaining, currentKind, canUndo, canRedo } = useReviewSession(moduleId, !cardStudy || !!selection, selection, resumed);
  const { reveal, rate, undo, redo, showNow } = session;
  const source = card ? [...(moduleId ? [] : [card.moduleName || "Untitled module"]), ...card.section] : [];

  const finished = queue !== null && !card && !loading && (nextDueAt !== null || (!error && skipped === 0));

  const actions = useRef({ undo, redo });
  actions.current = { undo, redo };
  useEffect(() => {
    reviewActionsStore.setState(() => ({
      counts,
      selectionRemaining,
      studyFinished: !!selection && finished,
      current: currentKind,
      canUndo,
      canRedo,
      undo: () => void undo(),
      redo: () => void redo(),
      // Statistics is a view of this review: going back picks it up.
      statistics: () => {
        parkReview(session, { module: moduleId, cardStudy });
        void router.navigate({ to: "/statistics", search: moduleId ? { module: moduleId } : {}, state: { returnTo: "review" } });
      },
    }));
  }, [counts, selectionRemaining, selection, finished, currentKind, canUndo, canRedo, undo, redo, router, session, moduleId, cardStudy]);
  useEffect(() => () => reviewActionsStore.setState(() => null), []);

  // The app menu's Undo and Redo, and ⌘Z and ⌘⇧Z, act on grades here.
  useNativeHistory({
    enabled: () => !isTypingInField(),
    undo: () => actions.current.undo(),
    redo: () => actions.current.redo(),
  }, true);

  const edit = () => {
    if (!card) return;
    parkReview(session, { module: moduleId, cardStudy });
    setModulePage(card.moduleId, "notes");
    requestCardReveal({ moduleId: card.moduleId, cardId: card.id, caret: true });
    void router.navigate({ to: "/$moduleId", params: { moduleId: card.moduleId }, state: { returnTo: "review" } });
  };

  const onKeyDown = useRef((_event: KeyboardEvent) => {});
  onKeyDown.current = event => {
    if (event.defaultPrevented || event.altKey) return;
    const target = event.target as HTMLElement | null;
    // Typing in the command palette or another field is not reviewing.
    if (target?.closest(OWN_KEYS)) return;
    if (event.metaKey || event.ctrlKey) {
      const history = capabilities.nativeMenu ? null : historyKey(event);
      if (!history) return;
      event.preventDefault();
      if (!event.repeat) void (history === "undo" ? undo() : redo());
      return;
    }
    const activates = event.key === " " || event.key === "Enter";
    // A held key must not run on through the cards, nor keep clicking a button.
    if (event.repeat) {
      if (activates) event.preventDefault();
      return;
    }
    if (activates) {
      const control = target?.closest<HTMLElement>("button, a[href], [role='button']");
      // A button reached with Tab handles Space and Enter itself. One a click
      // left focused must not take them from the card.
      if (control && focusedByTab()) return;
      control?.blur();
      event.preventDefault();
      if (!card) {
        if (canShowNow) showNow();
      } else if (!revealed) reveal();
      else void rate(3);
      return;
    }
    if (event.key.toLowerCase() === "e" && !event.shiftKey) {
      event.preventDefault();
      edit();
      return;
    }
    const grade = GRADES.find(({ key }) => key === event.key);
    if (grade && revealed) {
      event.preventDefault();
      void rate(grade.rating);
    }
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Only an untouched, empty review asks whether there is a card anywhere.
  const checkForCards = !selection && finished && nextDueAt === null && reviewed === 0;
  const due = useDueCounts(!selection && finished && nextDueAt === null);
  const leaveStudy = () => {
    clearParkedReview();
    void router.navigate({ to: "/review", search: { module: moduleId }, replace: true, state: {} });
  };
  const anyCards = useQuery({
    queryKey: [...dueCountsKey, "any-cards", moduleId ?? null],
    queryFn: () => hasCards(moduleId),
    enabled: checkForCards,
    gcTime: 0,
  });

  if (cardStudy && !selection) return <div className="grid justify-items-center gap-3 text-center">
    <p className="text-sm text-muted-foreground">This study selection has expired.</p>
    <Button variant="secondary" onClick={leaveStudy}>Return to review</Button>
  </div>;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 pb-2 pt-2 sm:pt-8">
      <div className="flex flex-col gap-5">
        {!selection && unindexed.length > 0 && (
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
        {finished && selection && <StudyFinished reviewed={reviewed} onLeave={leaveStudy} />}
        {finished && !selection && (!checkForCards || !anyCards.isPending) && (nextDueAt !== null || !due.isPending) && (
          checkForCards && anyCards.data === false && unindexed.length === 0
            ? <NoCards onImport={capabilities.folderImport ? () => requestApp(IMPORT_ANKI_EVENT) : undefined} />
            : <ReviewStatus held={!canShowNow} nextDueAt={nextDueAt} now={now} reviewed={reviewed} incomplete={unindexed.length > 0}
                dailyLimit={due.limitFor(moduleId)}>
                {nextDueAt === null && isTauri() && <Button variant="secondary" className="mt-2" onClick={() => requestStudyMore(moduleId)}>{studyMoreLabel}</Button>}
                {nextDueAt !== null && canShowNow && (
                  <Button variant="secondary" className="mt-2" onClick={() => showNow()}>
                    Show now
                    <Kbd>Space</Kbd>
                  </Button>
                )}
              </ReviewStatus>
        )}
        {!card && skipped > 0 && (
          <Button variant="secondary" onClick={session.retrySkipped}>Retry skipped cards ({skipped})</Button>
        )}
        {card && (
          <section className="min-w-0 py-7 sm:py-8" aria-label="Review card">
            {/* Where the card is written. */}
            <div className="mb-8 flex items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">{source.length > 0 && <MiddleTruncate text={source.join(" / ")} />}</p>
              <IconTooltip label="Edit in note" hint={formatKeys(action("review.edit").keys)} side="bottom">
                <Button variant="ghost" size="xs" className="-mr-2 text-muted-foreground" onClick={edit}>
                  <PencilLine />
                  Edit in note
                </Button>
              </IconTooltip>
            </div>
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
        <ReviewControls gradingDisabled={busy || loading} revealLabel={card.kind === "list" ? "Show next item" : undefined} revealed={revealed} preview={preview} now={now} onReveal={reveal} onRate={rating => void rate(rating)} />
      )}
    </div>
  );
}
