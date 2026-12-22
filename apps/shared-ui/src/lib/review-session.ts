import { endOfDay } from './day-clock';
import { siblingOf } from './card-id';
import { cardCountKind } from './card-count-kind';
import { CARD_UNDO_SUPERSEDED, cardHistory, setCardState, studyDay, undoCardState, type CardStateEdit, type CardStateUndoToken, type ReviewSource } from './card-state';
import { isLeech } from './card-leech';
import { call } from './backend';
import { writeCards } from './card-writes';
import { backfillCards } from './card-backfill';
import { dueCountsKey, flushCardSyncs } from './card-sync';
import { queryClient } from './query-client';
import { getScheduler, nextInQueue, reviewDueAt, separateSibling, previewDue, scheduleReview, type Grade, type StoredCard, type Scheduler } from './fsrs';

type GradeUndo = {
  previous: ReturnType<typeof reviewedFields>;
  previousFsrsModel: string | null;
  effects: CardStateUndoToken;
  reload: boolean;
};
type GradeStep = {
  kind: 'grade';
  before: StoredCard;
  result: ReturnType<typeof scheduleReview>;
  receipt?: GradeUndo;
  replayEffects?: CardStateUndoToken;
};
export type HistoryStep = GradeStep
  | { kind: 'state'; before: StoredCard; token: CardStateUndoToken; stays: boolean }
  | { kind: 'cram'; before: StoredCard };
const HISTORY_READ_RETRY_DELAYS = [100, 250];
const HISTORY_QUEUE_ERROR = 'Could not reload the review queue. Retry to continue.';
function reviewedFields(card: StoredCard) {
  const { dueAt, stability, stabilityFast, difficulty, scheduledDays, learningStep, state, scheduleStatus, lastReviewAt, reps, lapses } = card;
  return { dueAt, stability, stabilityFast, difficulty, scheduledDays, learningStep, state, scheduleStatus, lastReviewAt, reps, lapses };
}
function normalizeCard(card: StoredCard): StoredCard {
  return card.kind === "basic" && Array.isArray(card.back) && card.back.length > 0 && card.back.every(segment => segment.type === "block" && segment.revealStep === true)
    ? { ...card, kind: "list" } : card;
}
function countByState(queue: StoredCard[], now: number, dayEnd: number) {
  const counts = { new: 0, learning: 0, review: 0, laterToday: { new: 0, learning: 0, review: 0 } };
  for (const card of queue) {
    const dueAt = reviewDueAt(card);
    if (dueAt >= dayEnd) continue;
    (dueAt <= now ? counts : counts.laterToday)[cardCountKind(card.state)]++;
  }
  return counts;
}

// Each mounted review owns one session. Writes survive scope changes, but their
// results may only update the scope that admitted them.
export class ReviewSession {
  private queue: StoredCard[] | null = null;
  private readyImageCard?: StoredCard;
  private skipped = new Set<string>();
  private schedulers = new Map<string, Scheduler>();
  private source: ReviewSource = {};
  private selectionKey: string | undefined;
  private sectionPath: string[] | undefined;
  private consumed = new Set<string>();
  private dayEnd = Infinity;
  private undoSteps: HistoryStep[] = [];
  private redoSteps: HistoryStep[] = [];
  private scope: string | undefined;
  private cutoff: number | null = null;
  private generation = 0;
  private loadGeneration = 0;
  private loadedGeneration = -1;
  private writing: Promise<unknown> = Promise.resolve();
  private pending = false;
  private loading = false;
  private revealed = false;
  private revealedSteps = 0;
  private reviewed = 0;
  private error: string | null = null;
  private unindexed: { id: string; name: string }[] = [];
  private now = Date.now();
  private shownAt = this.now;
  private learnAhead = false;
  private earlyUntil: number | null = null;
  private retained: StoredCard | undefined;
  private historyReload: { restored?: StoredCard } | null = null;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private get reschedules() {
    return !this.source.selection || this.source.reschedule === true;
  }
  private schedulerKey(card: StoredCard) {
    return `${card.study?.desiredRetention ?? 0.90}/${card.study?.maxInterval ?? 36_500}`;
  }
  private async makeSchedulers(cards: StoredCard[]) {
    const configs = new Map(cards.map(card => [this.schedulerKey(card), card.study]));
    return new Map(await Promise.all([...configs].map(async ([key, options]) => [key, await getScheduler(options)] as const)));
  }
  private next(cards: StoredCard[], now: number, learnAhead: boolean) {
    return this.source.selection ? cards[0] : nextInQueue(cards, now, learnAhead);
  }
  private derive() {
    const queue = this.skipped.size || this.consumed.size
      ? this.queue?.filter(card => !this.skipped.has(card.id) && !this.consumed.has(card.id)) ?? null : this.queue;
    const card = this.retained ?? (queue ? this.next(queue, this.now, this.learnAhead)
      ?? (this.earlyUntil === null ? undefined : nextInQueue(queue, this.earlyUntil, false, this.now)) : undefined);
    const scheduler = card ? this.schedulers.get(this.schedulerKey(card)) : undefined;
    const nextDueAt = this.source.selection ? null : queue?.reduce<number | null>((soonest, card) => {
      const dueAt = reviewDueAt(card);
      return dueAt > this.now && (soonest === null || dueAt < soonest) ? dueAt : soonest;
    }, null) ?? null;
    return {
      cardReady: !!card && (card.kind !== 'occlusion' || this.readyImageCard === card),
      skipped: this.queue?.filter(card => this.skipped.has(card.id)).length ?? 0,
      queue: this.queue, card, now: this.now, revealed: this.revealed, revealedSteps: this.revealedSteps, reviewed: this.reviewed,
      error: this.error, unindexed: this.unindexed, loading: this.loading, busy: this.pending,
      counts: queue && !this.source.selection ? countByState(queue, this.now, this.dayEnd) : null,
      selectionRemaining: this.source.selection ? queue?.length ?? null : null,
      currentKind: card ? cardCountKind(card.state) : null,
      canUndo: this.queue !== null && this.undoSteps.length > 0, canRedo: this.queue !== null && this.redoSteps.length > 0,
      preview: this.reschedules && scheduler && card && this.revealed ? previewDue(scheduler, card, this.now) : null,
      nextDueAt, canShowNow: queue !== null && nextDueAt !== null && nextInQueue(queue, nextDueAt, false, this.now) !== undefined,
    };
  }
  private snapshot = this.derive();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.emit();
    return () => { this.listeners.delete(listener); if (!this.listeners.size) clearTimeout(this.timer); };
  };
  private emit() {
    const previous = this.snapshot.card;
    this.snapshot = this.derive();
    if (this.readyImageCard !== this.snapshot.card) this.readyImageCard = undefined;
    if (previous?.id !== this.snapshot.card?.id || previous?.reps !== this.snapshot.card?.reps) this.shownAt = Date.now();
    for (const listener of this.listeners) listener();
    clearTimeout(this.timer);
    const wake = Math.min(this.snapshot.nextDueAt ?? Infinity, this.dayEnd);
    if (this.listeners.size && Number.isFinite(wake)) {
      const delay = Math.min(wake - Date.now() + 50, this.snapshot.card ? 2 ** 31 - 1 : 30_000);
      this.timer = setTimeout(() => {
        if (Date.now() >= this.dayEnd) {
          this.dayEnd = Infinity;
          this.refresh();
        } else { this.advanceClock(); this.emit(); }
      }, Math.max(delay, 0));
    }
  }
  private advanceClock() {
    // A newly due card can take priority after the current answer.
    this.retained ??= this.snapshot.card;
    this.now = Date.now();
  }
  setLearnAhead(value: boolean) { this.learnAhead = value; this.emit(); }
  refresh = () => { if (this.generation > 0) void this.loadSource(this.source, this.cutoff); };
  load(moduleId?: string, createdAtCutoff: number | null = null) {
    return this.loadSource({ moduleId }, createdAtCutoff);
  }
  private readQueue(moduleId: string | undefined, createdAtCutoff: number | null, studyNow: number, retainedId?: string) {
    return call<StoredCard[]>('due_cards', {
      section: this.sectionPath, moduleId: moduleId ?? null, now: endOfDay(studyNow), studyNow, createdAtCutoff, retainedId, selection: this.source.selection,
    });
  }
  async loadSource(source: ReviewSource, createdAtCutoff: number | null = null) {
    const moduleId = source.moduleId;
    const key = source.selection ? JSON.stringify([source.selection, source.reschedule === true]) : source.section ? JSON.stringify([source.section, source.headingId]) : undefined;
    const switched = this.scope !== moduleId || key !== this.selectionKey;
    const same = this.loadedGeneration === this.generation && !switched;
    this.source = source;
    if (switched || this.generation === 0) {
      this.generation++; this.scope = moduleId; this.selectionKey = key; this.retained = undefined;
      this.queue = null; this.unindexed = []; this.skipped.clear(); this.consumed.clear();
      this.revealed = false; this.revealedSteps = 0;
      this.historyReload = null;
      this.error = null; this.reviewed = 0; this.earlyUntil = null; this.undoSteps = []; this.redoSteps = [];
    }
    this.cutoff = createdAtCutoff;
    const token = ++this.loadGeneration;
    this.loading = true;
    if (this.queue === null) this.error = null;
    this.emit();
    try {
      await this.writing;
      await backfillCards();
      await flushCardSyncs();
      if (token !== this.loadGeneration) return;
      const { section, headingId } = source;
      const path = section && headingId && moduleId
        ? await import('./review-sections').then(({ currentSection }) => currentSection(moduleId, headingId, section)).catch(() => section)
        : section;
      if (token !== this.loadGeneration) return;
      this.sectionPath = path;
      const previous = this.snapshot.card ?? this.historyReload?.restored;
      const studyNow = Date.now();
      const [day, unindexed, loadedCards] = await Promise.all([
        studyDay(studyNow).catch(() => undefined),
        call<{ id: string; name: string }[]>('unindexed_card_modules'),
        this.readQueue(moduleId, createdAtCutoff, studyNow, same ? previous?.id : undefined),
      ]);
      if (token !== this.loadGeneration) return;
      const active = same && previous ? loadedCards.find(card => card.id === previous.id) : undefined;
      // A history target can still exist after it leaves the due queue.
      const liveIds = new Set(loadedCards.map(card => card.id));
      const historyModules = new Set([...this.undoSteps, ...this.redoSteps]
        .filter(step => !liveIds.has(step.before.id)).map(step => step.before.moduleId));
      const schedules = await Promise.all([...historyModules].map(moduleId => call<{ id: string }[]>('card_schedules', { moduleId })));
      if (token !== this.loadGeneration) return;
      for (const cards of schedules) for (const card of cards) liveIds.add(card.id);
      this.undoSteps = this.undoSteps.filter(step => liveIds.has(step.before.id));
      this.redoSteps = this.redoSteps.filter(step => liveIds.has(step.before.id));
      const cards = loadedCards.map(normalizeCard);
      const schedulers = await this.makeSchedulers(cards);
      if (token !== this.loadGeneration) return;
      this.schedulers = schedulers;
      this.dayEnd = day?.end ?? endOfDay(studyNow);
      this.retained = active && cards.find(card => card.id === active.id && card.reps === previous?.reps);
      this.now = Date.now();
      if (!this.retained) this.earlyUntil = null;
      const next = this.retained ?? this.next(cards.filter(card => !this.consumed.has(card.id)), this.now, this.learnAhead);
      if (next?.id !== previous?.id || next?.reps !== previous?.reps ||
        next?.kind !== previous?.kind ||
        (next && previous && (JSON.stringify(next.front) !== JSON.stringify(previous.front) ||
          JSON.stringify(next.back) !== JSON.stringify(previous.back)))) {
        this.revealed = false;
        this.revealedSteps = 0;
        this.shownAt = this.now;
      }
      this.queue = cards; this.loadedGeneration = this.generation;
      // Loading a parked review: time spent in the note is not time on the card.
      if (!this.listeners.size) this.shownAt = this.now;
      if (this.historyReload) { this.historyReload = null; this.error = null; }
      this.unindexed = unindexed.filter(note => !moduleId || note.id === moduleId);
    } catch (error) { if (token === this.loadGeneration) this.error = this.historyReload ? HISTORY_QUEUE_ERROR : String(error); }
    finally { if (token === this.loadGeneration) { this.loading = false; this.emit(); } }
  }
  setImageReady = (card: StoredCard, ready: boolean) => {
    if (this.snapshot.card !== card || this.snapshot.cardReady === ready) return;
    this.readyImageCard = ready ? card : undefined;
    this.emit();
  };
  skipImage = () => {
    const { card, cardReady } = this.snapshot;
    if (!card || cardReady || this.loading || this.pending) return;
    this.skipped.add(card.id);
    this.retained = undefined; this.earlyUntil = null;
    this.revealed = false; this.revealedSteps = 0;
    this.now = Date.now();
    this.emit();
  };
  retrySkipped = () => {
    this.skipped.clear();
    this.now = Date.now();
    this.emit();
  };
  reveal = () => {
    const { card } = this.snapshot;
    if (!card || !this.snapshot.cardReady || this.revealed) return;
    this.advanceClock();
    this.revealedSteps++;
    this.revealed = card.kind !== "list" || Array.isArray(card.back) && this.revealedSteps >= card.back.length;
    this.emit();
  };
  showNow = () => { this.earlyUntil = this.snapshot.nextDueAt; this.emit(); };
  // `run` returns true when the card stays as it is, so the face shown stays too.
  private async action(run: (mine: number) => Promise<boolean | void>) {
    if (this.pending || this.loading || this.queue === null) return;
    this.pending = true;
    const mine = this.generation;
    const shown = this.snapshot.card?.id;
    let keepFace = false;
    // Track the entire operation, including sibling availability, before any
    // later scope load is allowed to read storage.
    const operation = (async () => {
      try { keepFace = await run(mine) === true; }
      catch (error) { if (mine === this.generation) this.error = String(error); }
      finally {
        this.pending = false;
        void queryClient.invalidateQueries({ queryKey: dueCountsKey });
        if (mine === this.generation) {
          if (!keepFace || !shown || this.retained?.id !== shown) { this.revealed = false; this.revealedSteps = 0; }
          this.now = Date.now(); this.earlyUntil = null;
        }
        this.emit();
      }
    })();
    this.writing = operation;
    this.emit();
    await operation;
  }
  private writeGrade(step: GradeStep, redo = false) {
    const card = step.before;
    return writeCards<GradeUndo>('review_card', {
      cardId: card.id, expectedReps: card.storedReps ?? card.reps, expectedSchedule: reviewedFields(card),
      expectedRevision: card.scheduleRevision,
      replayEffects: redo ? step.replayEffects ?? [] : undefined,
      card: step.result.card, log: step.result.log,
    });
  }
  // Resolves to the grade's step when it made the card a leech and suspended it.
  rate = async (rating: Grade) => {
    let leeched: HistoryStep | undefined;
    const { card } = this.snapshot;
    if (!card || !this.snapshot.cardReady || !this.revealed) return;
    const scheduler = this.schedulers.get(this.schedulerKey(card));
    if (!scheduler) return;
    await this.action(async mine => {
      if (!this.reschedules) {
        this.consumed.add(card.id);
        this.finishStep({ kind: 'cram', before: card });
        this.reviewed++;
        return;
      }
      const reviewTime = Date.now();
      const step: GradeStep = { kind: 'grade', before: card, result: scheduleReview(scheduler, card, rating, reviewTime, reviewTime - this.shownAt) };
      step.receipt = await this.writeGrade(step);
      if (mine !== this.generation) return;
      this.finishStep(step);
      this.reviewed++;
      if (this.source.selection) this.consumed.add(card.id);
      // Only a lapse can make a leech, and its effects ask for a reload.
      if (rating === 1 && step.receipt?.reload) {
        const history = await cardHistory(card.id).catch(() => null);
        if (history?.schedule?.metadata?.suspended && isLeech(history.schedule)) leeched = step;
      }
      if (step.receipt?.reload || this.source.selection) return this.reloadAfterHistoryWrite(mine);
      const remaining = (this.queue ?? []).filter(queued => queued.id !== card.id);
      const hasSibling = card.kind === 'basic' && remaining.some(queued => queued.kind === 'basic' && queued.moduleId === card.moduleId && queued.id === siblingOf(card.id));
      const coreCards = !hasSibling ? [] : await call<StoredCard[]>('due_cards', { moduleId: card.moduleId, now: Number.MAX_SAFE_INTEGER, createdAtCutoff: null }).catch(() => null);
      if (mine !== this.generation) return;
      // The grade is committed. Recover the queue without submitting it again.
      if (!coreCards) return this.reloadAfterHistoryWrite(mine);
      const rest = separateSibling(remaining, card, coreCards);
      const rated = { ...card, ...step.result.card, storedReps: undefined, queueDueAt: undefined };
      this.queue = reviewDueAt(rated) < this.dayEnd ? [...rest, rated] : rest;
    });
    return leeched;
  };
  private finishStep(step: HistoryStep) {
    this.error = null;
    this.retained = undefined;
    this.undoSteps.push(step);
    this.redoSteps = [];
  }
  // Resolves to the history step, or nothing when nothing changed. Edits can be
  // computed once grading is held off, so they land on the card shown now.
  editCurrentCard = async (edits: CardStateEdit[] | (() => Promise<CardStateEdit[]>)) => {
    const { card } = this.snapshot;
    if (!card) return;
    let done: HistoryStep | undefined;
    await this.action(async mine => {
      const changes = typeof edits === 'function' ? await edits() : edits;
      const token = await setCardState([card.id], changes);
      if (mine !== this.generation || token.length === 0) return true;
      // A flag or tag leaves the card where it is in the queue.
      const stays = changes.every(edit => edit.field === 'flag' || edit.field === 'tags');
      done = { kind: 'state', before: card, token, stays };
      this.finishStep(done);
      await this.reloadAfterHistoryWrite(mine, stays ? card : undefined);
      return stays;
    });
    return done;
  };
  private async reloadAfterHistoryWrite(mine: number, restored?: StoredCard) {
    for (let attempt = 0; mine === this.generation; attempt++) {
      try {
        const { cards, dayEnd } = await this.readHistoryQueue(restored);
        const schedulers = await this.makeSchedulers(cards);
        if (mine === this.generation) {
          this.schedulers = schedulers;
          this.dayEnd = dayEnd;
          this.queue = cards;
          this.retained = restored && cards.find(card => card.id === restored.id);
          this.historyReload = null;
        }
        return;
      } catch {
        if (mine !== this.generation) return;
        this.queue = null;
        this.retained = undefined;
        this.historyReload = { restored };
        const delay = HISTORY_READ_RETRY_DELAYS[attempt];
        if (delay === undefined) {
          this.error = HISTORY_QUEUE_ERROR;
          return;
        }
        this.emit();
        await new Promise<void>(resolve => setTimeout(resolve, delay));
        // Review closed while waiting: the next open loads the queue itself.
        if (!this.listeners.size) return;
      }
    }
  }
  private async readHistoryQueue(restored?: StoredCard) {
    const studyNow = Date.now();
    const [day, cards] = await Promise.all([
      studyDay(studyNow).catch(() => undefined),
      this.readQueue(this.scope, this.cutoff, studyNow, restored?.id),
    ]);
    return { cards: cards.map(normalizeCard), dayEnd: day?.end ?? endOfDay(studyNow) };
  }
  private async revertStateStep(step: Extract<HistoryStep, { kind: 'state' }>, steps: HistoryStep[], mine: number) {
    const inverse = await undoCardState(step.token);
    if (mine !== this.generation) return false;
    if (inverse === null) {
      steps.pop();
      this.error = CARD_UNDO_SUPERSEDED;
      await this.reloadAfterHistoryWrite(mine, this.snapshot.card);
      return false;
    }
    step.token = inverse;
    return true;
  }
  // With `expected`, only if that is still the latest step.
  undo = async (expected?: HistoryStep) => {
    const step = this.undoSteps[this.undoSteps.length - 1];
    if (!step || expected && step !== expected) return;
    await this.action(async mine => {
      if (step.kind === 'grade') {
        step.replayEffects = await writeCards<CardStateUndoToken>('undo_review', {
          cardId: step.before.id, expectedReps: step.result.card.reps,
          previous: step.receipt?.previous ?? reviewedFields(step.before),
          previousFsrsModel: step.receipt ? step.receipt.previousFsrsModel : step.before.fsrsModel,
          reviewTime: step.result.log.reviewTime, effects: step.receipt?.effects,
        });
      } else if (step.kind === 'state' && !await this.revertStateStep(step, this.undoSteps, mine)) {
        return;
      }
      if (mine !== this.generation) return;
      this.error = null; this.undoSteps.pop(); this.redoSteps.push(step); this.retained = undefined;
      if (step.kind !== 'state') { this.reviewed--; this.consumed.delete(step.before.id); }
      if (step.kind === 'cram') {
        // Practice uses the current selection, including any changes since the answer.
        await this.reloadAfterHistoryWrite(mine);
        if (mine === this.generation) {
          this.retained = this.queue?.find(card => card.id === step.before.id);
          if (this.queue && !this.retained) this.redoSteps.pop();
        }
      } else await this.reloadAfterHistoryWrite(mine, step.before);
      return step.kind === 'state' && step.stays;
    });
  };
  redo = async () => {
    const step = this.redoSteps[this.redoSteps.length - 1];
    if (!step) return;
    await this.action(async mine => {
      if (step.kind === 'grade') step.receipt = await this.writeGrade(step, true);
      else if (step.kind === 'state' && !await this.revertStateStep(step, this.redoSteps, mine)) return;
      if (mine !== this.generation) return;
      this.error = null; this.redoSteps.pop(); this.undoSteps.push(step); this.retained = undefined;
      if (step.kind !== 'state') {
        this.reviewed++;
        if (this.source.selection) this.consumed.add(step.before.id);
      }
      const stays = step.kind === 'state' && step.stays;
      if (step.kind !== 'cram') await this.reloadAfterHistoryWrite(mine, stays ? step.before : undefined);
      return stays;
    });
  };
}
