import { CardState, getScheduler, scheduleReview, type Grade, type ReviewedCard, type ReviewLog, type StoredCard } from "./fsrs.ts";
import type { CardMapping } from "./anki-import.ts";

export type ImportedHistory = { card_id: string; card: ReviewedCard; logs: ReviewLog[]; fsrs_model: string };

const day = 86400000;
const states = { new: CardState.New, learning: CardState.Learning, review: CardState.Review, relearning: CardState.Relearning };

export async function ankiHistory({ cardId, anki }: CardMapping): Promise<ImportedHistory | null> {
  const valid = anki.reviews.filter(review => [1, 2, 3, 4].includes(review.rating));
  if (!valid.length && anki.kind === "new") return null;
  const logs: ReviewLog[] = [];
  let replay: ReviewedCard | undefined;
  if (valid.length) {
    const scheduler = await getScheduler();
    let current: StoredCard = {
      id: cardId, moduleId: "", moduleName: "", section: [], kind: "basic", front: [], back: [],
      dueAt: valid[0].time, stability: 0, stabilityFast: 0, difficulty: 0, scheduledDays: 0,
      learningStep: 0, state: CardState.New, scheduleStatus: "new", lastReviewAt: null,
      reps: 0, lapses: 0, fsrsModel: null,
    };
    for (const review of [...valid].sort((a, b) => a.time - b.time)) {
      const result = scheduleReview(scheduler, current, review.rating as Grade, review.time, review.durationMs);
      current = { ...current, ...result.card };
      replay = result.card;
      logs.push(review.kind === undefined ? result.log : {
        ...result.log,
        state: states[review.kind],
        scheduleStatus: review.kind,
        scheduledDays: review.previousIntervalDays ?? result.log.scheduledDays,
      });
    }
  }
  // The log estimates FSRS memory. The source card determines when and how it is next studied.
  const stability = replay?.stability ?? Math.max(0.01, anki.intervalDays);
  const difficulty = replay?.difficulty ?? Math.max(1, Math.min(10, 11 - (anki.ease - 1) / (Math.exp(1.8722) * stability ** -0.1666 * Math.expm1(0.1 * 0.796))));
  const current = replay ?? { learningStep: 0 };
  const dueAt = anki.due ?? replay?.dueAt ?? Date.now();
  return { card_id: cardId, fsrs_model: "fsrs-7", logs, card: {
    ...current, dueAt, stability, stabilityFast: replay?.stabilityFast ?? 0.8 * stability, difficulty,
    scheduledDays: anki.intervalDays, state: states[anki.kind], scheduleStatus: anki.kind,
    lastReviewAt: replay?.lastReviewAt ?? (anki.reps > 0 ? dueAt - Math.round(anki.intervalDays * day) : null),
    reps: anki.reps, lapses: anki.lapses,
  } };
}
