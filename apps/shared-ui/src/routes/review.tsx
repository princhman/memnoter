import { isOnboardingModule } from "@/lib/onboarding";
import { MiddleTruncate } from "@/components/middle-truncate";
import { Kbd } from "@/components/ui/kbd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { createFileRoute, useLocation, useRouter } from "@tanstack/react-router";
import { ReviewStatus, StudyFinished, UnindexedNotes } from "@/components/review-status";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { reserveToastBottomBar } from "@/components/ui/sonner";
import { CardCounts } from "@/components/card-counts";
import { CardFace } from "@/components/card-face";
import { CardInfoSheet } from "@/components/card-info-sheet";
import { ReviewControls } from "@/components/review-controls";
import { createdAtCutoff } from "@/lib/card-sync";
import { GRADES, type Grade } from "@/lib/fsrs";
import { appStore, setModulePage } from "@/lib/store";
import { requestCardReveal } from "@/lib/card-reveal";
import { capabilities } from "@/lib/backend";
import { useNativeHistory } from "@/lib/native-history";
import { reviewActionsStore } from "@/lib/review-actions";
import { reviewDay, useReviewSession, type PreparedReview } from "@/lib/use-review-session";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { focusedByTab } from "@/lib/input-modality";
import { clearParkedReview, inReviewSession, parkedReview, parkReview, reviewSessionKey, type ReviewSearch } from "@/lib/review-resume";
import { action, formatKeys } from "@/lib/shortcuts";
import { PencilLine, TriangleAlert } from "lucide-react";
import { isLeech } from "@/lib/card-leech";
import { TypedAnswer, UNTOUCHED_ANSWER } from "@/components/typed-answer";
import { expectedAnswer } from "@/lib/typed-answer";
import { useSelector } from "@tanstack/react-store";
import {
  CardActionMenuItems, CardActionsMenu, CardFlagIcon, CARD_FLAGS, CardForgetDialog, CardSetDueDialog, CardTagEditor,
  type CardAction,
} from "@/components/cards/card-actions";
import { useBrowserTags } from "@/components/cards/use-browse-cards";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { cardDueTimes, type CardDueDate } from "@/lib/card-due-date";
import { studyDay, type CardFlag, type CardStateEdit } from "@/lib/card-state";
import { ReviewSession, type HistoryStep } from "@/lib/review-session";
import { REVIEW_CARD_KEYS, reviewCardKey } from "@/lib/review-keys";

import { cardStudySource } from "@/lib/card-study-selection";

import { flushSaves } from "@/lib/saves";
import { prepareReviewHome, ReviewHome } from "@/components/review-home";
import { useBackToReview } from "@/hooks/use-statistics";
import type { ReviewSource } from "@/lib/card-state";

function reviewSource(search: ReviewSearch): ReviewSource | undefined {
  return search.cardStudy ? cardStudySource(search.cardStudy)
    : { moduleId: search.module, section: search.section, headingId: search.heading };
}

export const Route = createFileRoute("/review")({
  validateSearch: (search: Record<string, unknown>): ReviewSearch => ({
    module: typeof search.module === "string" ? search.module : undefined,
    today: search.today === true ? true : undefined,
    part: search.part === true ? true : undefined,
    section: typeof search.module === "string" && Array.isArray(search.section) && search.section.length
      && search.section.every(title => typeof title === "string") ? search.section : undefined,
    heading: typeof search.heading === "string" ? search.heading : undefined,
    cardStudy: typeof search.cardStudy === "string" ? search.cardStudy : undefined,
  }),
  loaderDeps: ({ search }) => search,
  gcTime: 0,
  pendingMs: 500,
  pendingMinMs: 0,
  pendingComponent: ReviewPending,
  beforeLoad: async ({ search }): Promise<{ prepared?: PreparedReview }> => {
    if (!inReviewSession(search)) {
      await prepareReviewHome(search.module);
      return {};
    }
    if (!await flushSaves()) throw new Error("Could not save the note. Try again.");
    const source = reviewSource(search);
    const cutoff = createdAtCutoff();
    const day = reviewDay();
    // Prepare both new and parked sessions before replacing the current page.
    const session = parkedReview(search) ?? new ReviewSession();
    session.setLearnAhead(appStore.state.learnAhead);
    if (source) await session.loadSource(source, cutoff);
    return { prepared: { session, source, cutoff, day } };
  },
  component: ReviewPage,
});

function ReviewPending() {
  const search = useLocation({ select: location => location.search });
  return <p role="status" className="pt-10 text-center text-muted-foreground">
    {inReviewSession(search) ? "Loading cards…" : "Loading review…"}
  </p>;
}

function ReviewPage() {
  const search = Route.useSearch();
  const { prepared } = Route.useRouteContext();
  return prepared ? <Review key={reviewSessionKey(search)} search={search} prepared={prepared} />
    : <ReviewHome key={search.module} moduleId={search.module} />;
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

// Fields, such as the command palette's search, keep their own undo, and an
// open dialog is answered before anything behind it changes.
function isTypingInField() {
  const field = document.activeElement?.closest(OWN_KEYS);
  return !!field && !field.matches(UNTOUCHED_ANSWER);
}

// One toast at a time names the last card action and offers to take it back.
const REVIEW_TOAST = "review-card-action";

function Review({ search, prepared }: { search: ReviewSearch; prepared: PreparedReview }) {
  const { module: moduleId, cardStudy, section } = search;
  const { source } = prepared;
  const selection = source?.selection;
  const router = useRouter();
  const [scope] = useState(search);
  const { session, queue, card, cardReady, skipped, loading, busy, now, revealed, reviewed, error, unindexed, preview,
    nextDueAt, canShowNow, counts, selectionRemaining, currentKind, canUndo, canRedo } = useReviewSession(prepared);
  const backToReview = useBackToReview();
  useLayoutEffect(() => {
    clearParkedReview(scope);
    return () => parkReview(session, scope);
  }, [session, scope]);
  const { reveal, showNow } = session;
  const tags = useBrowserTags(moduleId);
  const [editing, setEditing] = useState<{ action: "tags" | "due" | "forget"; cardId: string }>();
  const [info, setInfo] = useState(false);
  const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setHeaderActions(document.getElementById("page-actions-slot")), []);
  const typeAnswer = useSelector(appStore, state => state.typeAnswer);
  const answerInput = useRef<HTMLInputElement>(null);
  // A closed dialog or sheet hands the keyboard back to the answer box, a frame
  // after it has returned focus to the button that opened it.
  useEffect(() => {
    if (editing || info) return;
    const frame = requestAnimationFrame(() => answerInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [editing, info]);

  // Anything that changes the history retires the toast's Undo.
  const [history] = useState(() => {
    const undo = (step?: HistoryStep) => { toast.dismiss(REVIEW_TOAST); return session.undo(step); };
    const redo = () => { toast.dismiss(REVIEW_TOAST); return session.redo(); };
    const say = (message: string, step: HistoryStep) => {
      toast(message, { id: REVIEW_TOAST, duration: 5000, action: { label: "Undo", onClick: () => void undo(step) } });
    };
    const rate = async (rating: Grade) => {
      toast.dismiss(REVIEW_TOAST);
      const leeched = await session.rate(rating);
      if (leeched) say("Card suspended: you keep forgetting it. Try rewording it.", leeched);
    };
    const edit = async (message: string, edits: CardStateEdit[] | (() => Promise<CardStateEdit[]>)) => {
      const step = await session.editCurrentCard(edits);
      if (step) say(message, step);
    };
    return { undo, redo, rate, edit };
  });
  const { undo, redo, rate } = history;
  useEffect(() => () => { toast.dismiss(REVIEW_TOAST); }, []);

  const flagCard = (flag: CardFlag) => void history.edit(
    flag ? `Flagged ${CARD_FLAGS[flag].name.toLowerCase()}` : "Flag removed", [{ field: "flag", value: flag }]);

  const cardAction = (command: CardAction) => {
    if (!card) return;
    switch (command) {
      case "suspend": void history.edit("Card suspended", [{ field: "suspended", value: true }]); break;
      case "bury": void history.edit("Buried until tomorrow",
        async () => [{ field: "buriedUntil", value: (await studyDay()).end }]); break;
      case "tags":
      case "due":
      case "forget": setEditing({ action: command, cardId: card.id }); break;
    }
  };

  // A dialog's answer applies only to the card it was opened on.
  const answerDialog = (message: string, edits: CardStateEdit[] | (() => Promise<CardStateEdit[]>)) => {
    const target = editing?.cardId;
    setEditing(undefined);
    if (session.getSnapshot().card?.id === target) void history.edit(message, edits);
  };
  const setDue = (date: CardDueDate) => answerDialog("Due date changed", async () => {
    const setAt = Date.now();
    return [{ field: "dueRange", value: { dates: await cardDueTimes(date, setAt), setAt } }];
  });
  const provenance = card ? [
    card.moduleName || "Untitled module",
    ...card.section.filter((_, index) => !section || index !== section.length - 1),
  ] : [];

  const finished = queue !== null && !card && !loading && (nextDueAt !== null || (!error && skipped === 0));

  useEffect(() => {
    reviewActionsStore.setState(() => ({
      sectionTitle: section && (card?.section[section.length - 1] ?? section[section.length - 1]),
      canUndo,
      canRedo,
      undo: () => void undo(),
      redo: () => void redo(),
    }));
  }, [section, card, canUndo, canRedo, undo, redo]);
  useEffect(() => () => reviewActionsStore.setState(() => null), []);

  // The app menu's Undo and Redo, and ⌘Z and ⌘⇧Z, act on grades here.
  useNativeHistory({
    enabled: () => !isTypingInField(),
    undo: () => undo(),
    redo: () => redo(),
  }, true);

  const edit = () => {
    if (!card) return;
    parkReview(session, search);
    setModulePage(card.moduleId, "notes");
    requestCardReveal({ moduleId: card.moduleId, cardId: card.id, caret: true });
    void router.navigate({ to: "/$moduleId", params: { moduleId: card.moduleId }, state: { returnTo: "review" } });
  };

  const onKeyDown = useRef((_event: KeyboardEvent) => {});
  onKeyDown.current = event => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    // Typing in the command palette or another field is not reviewing.
    if (target?.closest(OWN_KEYS) && !(target.matches(UNTOUCHED_ANSWER) && historyKey(event))) return;
    const command = reviewCardKey(event);
    if (command) {
      // Also keeps Control and a number from the browser's own use.
      event.preventDefault();
      if (event.repeat || !card) return;
      // The current flag's number takes it off again.
      if ("flag" in command) flagCard(command.flag === card.metadata?.flag ? 0 : command.flag);
      else cardAction(command.action);
      return;
    }
    if (event.altKey) return;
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

  const expected = typeAnswer && card ? expectedAnswer(card.kind, card.back) : null;
  // A closing menu hands the keyboard back to the answer box, but never takes it
  // from a dialog or sheet the menu has just opened.
  const menuFocus = expected === null || editing || info ? undefined : () => answerInput.current ?? true;
  const flag = card?.metadata?.flag ?? 0;
  const flagLabel = `${CARD_FLAGS[flag].name} flag`;

  const menu = card && {
    onAction: cardAction,
    onFlag: flagCard,
    flag,
    canStudy: false,
    canUnsuspend: false,
    canUnbury: false,
    keys: REVIEW_CARD_KEYS,
    onInfo: () => { toast.dismiss(REVIEW_TOAST); setInfo(true); },
  };
  const cardActions = (
    <div className="flex shrink-0 items-center gap-2">
      {flag > 0 && <IconTooltip label={flagLabel} hint={formatKeys(REVIEW_CARD_KEYS.flag(flag))} side="bottom">
        <span role="img" aria-label={flagLabel} className="flex [&_svg]:size-3.5"><CardFlagIcon flag={flag} /></span>
      </IconTooltip>}
      {selectionRemaining ? <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground">
        {selectionRemaining.toLocaleString()} left
      </span> : counts && <CardCounts className="shrink-0 text-sm" counts={counts} current={currentKind} />}
      {menu && <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Current card">
        <ToolButton label="Edit in note" hint={formatKeys(action("review.edit").keys)} side="bottom" onClick={edit}>
          <PencilLine />
        </ToolButton>
        <CardActionsMenu {...menu} finalFocus={menuFocus} size="icon-sm" tooltip="Card actions" />
      </div>}
    </div>
  );

  if (cardStudy && !source) return <div className="grid justify-items-center gap-3 text-center">
    <p className="text-sm text-muted-foreground">This study selection has expired.</p>
    <Button variant="secondary" onClick={backToReview}>Return to review</Button>
  </div>;

  return (
    <div data-onboarding-review={isOnboardingModule(moduleId) || undefined} className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 pb-2 pt-2 sm:pt-8">
      {headerActions && createPortal(cardActions, headerActions)}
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
            {!card && <Button variant="secondary" onClick={session.retryLoad}>Retry</Button>}
          </div>
        )}
        {finished && selection && <StudyFinished reviewed={reviewed} onLeave={backToReview} />}
        {finished && !selection && (
          <ReviewStatus held={!canShowNow} nextDueAt={nextDueAt} now={now} reviewed={reviewed} incomplete={unindexed.length > 0}>
            <div className="flex flex-wrap justify-center gap-2">
              {nextDueAt !== null && canShowNow && (
                <Button onClick={() => showNow()}>Show now<Kbd>Space</Kbd></Button>
              )}
              <Button variant="secondary" onClick={backToReview}>Return to review</Button>
            </div>
          </ReviewStatus>
        )}
        {!card && skipped > 0 && (
          <Button variant="secondary" onClick={session.retrySkipped}>Retry skipped cards ({skipped})</Button>
        )}
        {card && menu && (
          <ContextMenu>
          <ContextMenuTrigger className="select-text" render={<section className="min-w-0 py-7 sm:py-8" aria-label="Review card" />}>
            {/* Where the card is written. */}
            <div className="relative mb-8 flex min-h-6 items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">{provenance.length > 0 && <MiddleTruncate text={provenance.join(" / ")} />}</p>
              {!headerActions && cardActions}
              {/* In the space above the card, so the card does not move. */}
              {isLeech(card) && (
                <p className="absolute inset-x-0 top-full mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
                  <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                  Leech: you keep forgetting this card. Try rewording it in the note.
                </p>
              )}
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
          </ContextMenuTrigger>
          <ContextMenuContent finalFocus={menuFocus}><CardActionMenuItems {...menu} /></ContextMenuContent>
          </ContextMenu>
        )}
      </div>

      {card && cardReady && expected !== null && (
        <TypedAnswer key={`${card.id}:${card.reps}:${reviewed}`} expected={expected} revealed={revealed} onReveal={reveal} inputRef={answerInput} />
      )}
      {card && !cardReady && <Button variant="secondary" disabled={loading || busy} onClick={session.skipImage}>Skip this card</Button>}
      {card && cardReady && (
        <ReviewControls ref={reserveToastBottomBar} gradingDisabled={busy || loading} revealKey={expected === null ? undefined : "Enter"} revealLabel={card.kind === "list" ? "Show next item" : undefined} revealed={revealed} preview={preview} now={now} onReveal={reveal} onRate={rating => void rate(rating)} />
      )}
      {info && card && <CardInfoSheet card={card} now={now} onClose={() => setInfo(false)} />}
      {editing?.action === "tags" && card && <CardTagEditor count={1} tags={tags} current={card.metadata?.tags ?? []}
        onClose={() => setEditing(undefined)}
        onApply={changes => answerDialog("Tags updated", [{ field: "tags", value: changes }])} />}
      {editing?.action === "due" && <CardSetDueDialog count={1} onClose={() => setEditing(undefined)} onApply={setDue} />}
      {editing?.action === "forget" && <CardForgetDialog count={1} onClose={() => setEditing(undefined)}
        onConfirm={() => answerDialog("Card reset to new",
          [{ field: "resetAt", value: Date.now() }, { field: "dueOverride", value: null }])} />}
    </div>
  );
}
