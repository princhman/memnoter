import { MiddleTruncate } from "@/components/middle-truncate";
import { Kbd } from "@/components/ui/kbd";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { NoCards, ReviewStatus, StudyFinished, UnindexedNotes } from "@/components/review-status";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { reserveToastBottomBar } from "@/components/ui/sonner";
import { CardFace } from "@/components/card-face";
import { CardInfoSheet } from "@/components/card-info-sheet";
import { ReviewControls } from "@/components/review-controls";
import { createdAtCutoff, dueCountsKey, flushCardSyncs, useDueCounts } from "@/lib/card-sync";
import { GRADES, type Grade } from "@/lib/fsrs";
import { appStore, setModulePage } from "@/lib/store";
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
import type { HistoryStep } from "@/lib/review-session";
import { REVIEW_CARD_KEYS, reviewCardKey } from "@/lib/review-keys";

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

// Fields, such as the command palette's search, keep their own undo, and an
// open dialog is answered before anything behind it changes.
function isTypingInField() {
  const field = document.activeElement?.closest(OWN_KEYS);
  return !!field && !field.matches(UNTOUCHED_ANSWER);
}

// One toast at a time names the last card action and offers to take it back.
const REVIEW_TOAST = "review-card-action";

function Review() {
  const { module: moduleId, cardStudy } = Route.useSearch();
  const selection = cardStudySource(cardStudy);
  const router = useRouter();
  const [resumed] = useState(() => parkedReview({ module: moduleId, cardStudy }));
  useEffect(() => clearParkedReview(), []);
  const { session, queue, card, cardReady, skipped, loading, busy, now, revealed, reviewed, error, unindexed, preview,
    nextDueAt, canShowNow, counts, selectionRemaining, currentKind, canUndo, canRedo } = useReviewSession(moduleId, !cardStudy || !!selection, selection, resumed);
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
  const source = card ? [...(moduleId ? [] : [card.moduleName || "Untitled module"]), ...card.section] : [];

  const finished = queue !== null && !card && !loading && (nextDueAt !== null || (!error && skipped === 0));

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
      openSubview: async to => {
        parkReview(session, { module: moduleId, cardStudy });
        await router.navigate({
          to,
          search: { module: moduleId },
          state: { returnTo: "review", reviewIndex: router.state.location.state.__TSR_index },
        });
      },
    }));
  }, [counts, selectionRemaining, selection, finished, currentKind, canUndo, canRedo, undo, redo, router, session, moduleId, cardStudy]);
  useEffect(() => () => reviewActionsStore.setState(() => null), []);

  // The app menu's Undo and Redo, and ⌘Z and ⌘⇧Z, act on grades here.
  useNativeHistory({
    enabled: () => !isTypingInField(),
    undo: () => undo(),
    redo: () => redo(),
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
  const cardActions = menu && (
    <div className="flex shrink-0 items-center gap-1" role="group" aria-label="Current card">
      <span className="flex w-4 shrink-0 items-center justify-center">
        {flag > 0 && <IconTooltip label={flagLabel} hint={formatKeys(REVIEW_CARD_KEYS.flag(flag))} side="bottom">
          <span role="img" aria-label={flagLabel} className="flex [&_svg]:size-3.5"><CardFlagIcon flag={flag} /></span>
        </IconTooltip>}
      </span>
      <ToolButton size="sm" label="Edit in note" hint={formatKeys(action("review.edit").keys)} side="bottom"
        className={selection ? "@max-[43rem]/app-header:w-7 @max-[43rem]/app-header:px-0" : undefined} onClick={edit}>
        <PencilLine />
        <span className={selection ? "@max-[43rem]/app-header:hidden" : undefined}>Edit</span>
      </ToolButton>
      <CardActionsMenu {...menu} finalFocus={menuFocus} size="icon-sm" tooltip="Card actions" />
    </div>
  );

  if (cardStudy && !selection) return <div className="grid justify-items-center gap-3 text-center">
    <p className="text-sm text-muted-foreground">This study selection has expired.</p>
    <Button variant="secondary" onClick={leaveStudy}>Return to review</Button>
  </div>;

  return (
    <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col gap-5 pb-2 pt-2 sm:pt-8">
      {headerActions && cardActions && createPortal(cardActions, headerActions)}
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
        {card && menu && (
          <ContextMenu>
          <ContextMenuTrigger className="select-text" render={<section className="min-w-0 py-7 sm:py-8" aria-label="Review card" />}>
            {/* Where the card is written. */}
            <div className="relative mb-8 flex min-h-6 items-center gap-3">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">{source.length > 0 && <MiddleTruncate text={source.join(" / ")} />}</p>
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
