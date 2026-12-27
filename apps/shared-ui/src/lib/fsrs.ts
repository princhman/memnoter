import { siblingOf } from "./card-id.ts";
import { cardCountKind } from "./card-count-kind.ts";
import {
  DefaultScheduler,
  Rating,
  type DefaultSchedulerCard,
  type DefaultSchedulerCardInput,
  type DefaultSchedulerRevlog,
} from "ts-fsrs";
import type { CardKind, CardPayload } from "./cards";
import type { CardMetadata, StudyOptions } from "./card-state";

// Scheduling runs here with ts-fsrs. Rust supplies the effective study options and stores the result.
export { State as CardState } from "ts-fsrs";

const FSRS_VERSION = "FSRS-7";

export type Scheduler = DefaultScheduler<"FSRS-7">;

const schedulers = new Map<string, Promise<Scheduler>>();

export function getScheduler(options?: Pick<StudyOptions, "desiredRetention" | "maxInterval">) {
  const desiredRetention = options?.desiredRetention ?? 0.90;
  const maximumInterval = options?.maxInterval ?? 36_500;
  const key = `${desiredRetention}/${maximumInterval}`;
  let scheduler = schedulers.get(key);
  if (!scheduler) {
    scheduler = DefaultScheduler({ version: FSRS_VERSION, desiredRetention, maximumInterval });
    if (schedulers.size >= 16) schedulers.clear();
    schedulers.set(key, scheduler);
  }
  return scheduler;
}

export const GRADES = [
  { rating: Rating.Again, label: "Again", key: "1" },
  { rating: Rating.Hard, label: "Hard", key: "2" },
  { rating: Rating.Good, label: "Good", key: "3" },
  { rating: Rating.Easy, label: "Easy", key: "4" },
] as const;

export type Grade = (typeof GRADES)[number]["rating"];

// FSRS fields as stored: times are epoch milliseconds.
export type FsrsFields = {
  dueAt: number;
  stability: number;
  stabilityFast: number;
  difficulty: number;
  scheduledDays: number;
  learningStep: number;
  state: number;
  scheduleStatus: string;
  lastReviewAt: number | null;
};

export type StoredCard = FsrsFields & {
  id: string;
  moduleId: string;
  moduleName: string;
  // Earliest review time imposed by the sibling, independent of FSRS.
  availableAt?: number;
  /** Core-computed queue eligibility, including whole-day and selection modes. */
  queueDueAt?: number;
  /** Optimistic write guard when a reset masks the repetitions in storage. */
  storedReps?: number;
  scheduleRevision?: { reset: string | null; dueOverride: string | null };
  study?: StudyOptions;
  metadata?: CardMetadata;
  // Titles of the headings the card sits under, outermost first.
  section: string[];
  kind: CardKind;
  front: CardPayload;
  back: CardPayload;
  reps: number;
  lapses: number;
  fsrsModel: string | null;
};

export type ReviewedCard = FsrsFields & { reps: number; lapses: number };

export type ReviewLog = FsrsFields & {
  rating: Grade;
  reviewTime: number;
  durationMs: number | null;
  fsrsModel: string;
};

function toFsrsCard(card: StoredCard): DefaultSchedulerCardInput {
  return {
    cardId: card.id,
    dueAt: new Date(card.dueAt),
    lastReviewAt: card.lastReviewAt === null ? null : new Date(card.lastReviewAt),
    stability: card.stability,
    stabilityFast: card.stabilityFast,
    difficulty: card.difficulty,
    scheduledDays: card.scheduledDays,
    learningStep: card.learningStep,
    state: card.state as DefaultSchedulerCardInput["state"],
    scheduleStatus: card.scheduleStatus as DefaultSchedulerCardInput["scheduleStatus"],
    reps: card.reps,
    lapses: card.lapses,
  };
}

function fieldsOf(card: DefaultSchedulerCard | DefaultSchedulerRevlog): FsrsFields {
  return {
    dueAt: card.dueAt.getTime(),
    stability: card.stability,
    stabilityFast: card.stabilityFast,
    difficulty: card.difficulty,
    scheduledDays: card.scheduledDays,
    learningStep: card.learningStep,
    state: card.state,
    scheduleStatus: card.scheduleStatus,
    lastReviewAt: card.lastReviewAt?.getTime() ?? null,
  };
}

export function scheduleReview(
  scheduler: Scheduler,
  card: StoredCard,
  rating: Grade,
  now: number,
  durationMs: number | null = null,
): { card: ReviewedCard; log: ReviewLog } {
  const result = scheduler.review({
    card: toFsrsCard(card),
    grade: rating,
    now: new Date(now),
  });
  return {
    card: { ...fieldsOf(result.card), reps: result.card.reps, lapses: result.card.lapses },
    log: {
      ...fieldsOf(result.revlog),
      rating,
      reviewTime: result.revlog.reviewTime.getTime(),
      durationMs,
      fsrsModel: FSRS_VERSION.toLowerCase(),
    },
  };
}

export function previewDue(
  scheduler: Scheduler,
  card: StoredCard,
  now: number,
): Record<Grade, number> {
  const due = {} as Record<Grade, number>;
  for (const item of scheduler.preview({ card: toFsrsCard(card), now: new Date(now) })) {
    due[item.grade as Grade] = item.card.dueAt.getTime();
  }
  return due;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function formatInterval(ms: number) {
  const round = (value: number) =>
    value < 10 ? String(Math.round(value * 10) / 10).replace(/\.0$/, "") : String(Math.round(value));
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))}m`;
  if (ms < DAY) return `${Math.round(ms / HOUR)}h`;
  const days = ms / DAY;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${round(days / 30)}mo`;
  return `${round(days / 365)}y`;
}

// With learn ahead on and no card due, a card due within this window is
// shown instead of waiting for it.
export const LEARN_AHEAD_MS = 20 * MINUTE;

type QueueCard = Pick<StoredCard, "dueAt" | "availableAt" | "queueDueAt">;
const duePriority = { learning: 0, review: 1, new: 2 };

export function reviewDueAt(card: QueueCard) {
  return card.queueDueAt ?? Math.max(card.dueAt, card.availableAt ?? 0);
}

// The core's due_cards query owns sibling availability, including synced
// reviews and undo. Copy only that value into the retained session snapshot.
export function separateSibling(queue: StoredCard[], reviewed: StoredCard, coreCards: readonly StoredCard[]) {
  if (reviewed.kind !== "basic") return queue;
  const siblingId = siblingOf(reviewed.id);
  const sibling = coreCards.find(card => card.moduleId === reviewed.moduleId && card.kind === "basic" && card.id === siblingId);
  if (!sibling) return queue;
  return queue.map(card => card.kind === "basic" && card.moduleId === reviewed.moduleId && card.id === siblingId
    ? { ...card, availableAt: sibling.availableAt, queueDueAt: sibling.queueDueAt }
    : card);
}

// Due learning and relearning come first, then reviews, then new cards.
// Learn ahead uses the earliest upcoming card once nothing is due.
export function nextInQueue<T extends QueueCard & Pick<StoredCard, "state">>(
  queue: readonly T[],
  now: number,
  learnAhead = false,
  availableNow = now,
) {
  const limit = now + (learnAhead ? LEARN_AHEAD_MS : 0);
  let next: T | undefined;
  let nextPriority = Infinity;
  let nextDueAt = Infinity;
  for (const card of queue) {
    const dueAt = reviewDueAt(card);
    if ((card.availableAt ?? 0) > availableNow || dueAt > limit) continue;
    const priority = dueAt <= availableNow ? duePriority[cardCountKind(card.state)] : 3;
    if (priority < nextPriority || (priority === nextPriority && dueAt < nextDueAt)) {
      next = card;
      nextPriority = priority;
      nextDueAt = dueAt;
    }
  }
  return next;
}
