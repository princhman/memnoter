import { call } from './backend';
import { writeCards } from './card-writes';
import { dueCountsKey } from './card-events';
import { queryClient } from './query-client';
import type { WritePermit } from './write-lifecycle';
import type { ReviewLog, StoredCard } from './fsrs';

export type CardFlag = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Epoch milliseconds. A review that used this override supersedes it. */
export type DueOverride = { due: number; setAt: number };

export type CardMetadata = {
  suspended: boolean;
  /** First moment the card can re-enter queues, usually the next study day. */
  buriedUntil: number | null;
  flag: CardFlag;
  tags: string[];
  resetAt: number | null;
  dueOverride: DueOverride | null;
};

export type CardStateEdit =
  | { field: 'suspended'; value: boolean }
  | { field: 'buriedUntil'; value: number | null }
  | { field: 'flag'; value: CardFlag | null }
  | { field: 'tags'; value: { add?: string[]; remove?: string[]; clear?: boolean } }
  | { field: 'resetAt'; value: number | null }
  | { field: 'dueOverride'; value: DueOverride | null }
  | { field: 'dueRange'; value: { dates: number[]; setAt: number } };

declare const undoToken: unique symbol;
/** Pass the returned token back unchanged. Undo returns the token for redo. */
export type CardStateUndoToken = readonly unknown[] & { readonly [undoToken]: true };

export type StudyOptions = {
  newPerDay: number | null;
  reviewsPerDay: number | null;
  burySiblings: boolean;
  desiredRetention: number;
  newCardOrder: 'created' | 'random';
  /** Days. */
  maxInterval: number;
  leechThreshold: number;
  leechAction: 'off' | 'tag' | 'tagAndSuspend';
};

export type GlobalStudyOptions = StudyOptions & { dayStartHour: number; wholeDayAtOnce: boolean };
export type StudyOptionsSnapshot = {
  global: GlobalStudyOptions;
  overrides: Record<string, Partial<StudyOptions>>;
};
export type StudyDay = { label: string; start: number; end: number; hour: number };

export type BrowserCardState = 'new' | 'learning' | 'review' | 'suspended' | 'buried' | 'leech' | 'flagged' | 'due';
export type BrowseCardSort = 'question' | 'answer' | 'module' | 'state' | 'due' | 'interval' | 'lapses' | 'reviews' | 'difficulty' | 'tags' | 'flag' | 'created';
export type BrowseCardTerm = (
  | { kind: 'text' | 'tag' | 'module'; value: string }
  | { kind: 'state'; value: BrowserCardState }
  | { kind: 'flag'; value: CardFlag }
  | { kind: 'property'; property: 'lapses' | 'interval' | 'due'; comparison: 'lt' | 'le' | 'eq' | 'ne' | 'ge' | 'gt'; value: number }
) & { negate?: boolean };

export type BrowseCardsQuery = {
  text?: string;
  terms?: BrowseCardTerm[];
  includeIds?: boolean;
  cardIds?: string[];
  moduleId?: string;
  /** A card can match more than one state. The filters are combined with OR. */
  states?: BrowserCardState[];
  flag?: CardFlag;
  tag?: string;
  includeTagChildren?: boolean;
  dueFrom?: number;
  dueTo?: number;
  minLapses?: number;
  maxLapses?: number;
  sort?: BrowseCardSort;
  descending?: boolean;
  limit?: number;
  offset?: number;
};
export type BrowseCard = StoredCard & { createdAt: number; metadata: CardMetadata };
export type BrowseCardsPage = { cards: BrowseCard[]; nextOffset: number | null; total: number; ids?: string[]; scopeTotal?: number };
export type TagCount = { tag: string; count: number };
export type CardHistory = { schedule: StoredCard & { metadata: CardMetadata }; logs: ReviewLog[] };

/** Different filters intersect. Tags are alternatives and include nested children. */
export type StudySelection = {
  tag?: string[];
  flag?: CardFlag;
  moduleIds?: string[];
  cardIds?: string[];
  forgottenDays?: number;
  dueWithinDays?: number;
  dueAheadDays?: number;
  random?: boolean;
  section?: string[];
};

/**
 * A selection crams by default. Opting into rescheduling bypasses queue
 * admission limits for this selection, but written grades still count that
 * study day: new grades use a new slot, review grades use a review slot,
 * and learning or relearning grades use neither. Undo gives the slot back.
 */
export type ReviewSource =
  | { moduleId?: string; selection?: undefined; reschedule?: true; section?: string[]; headingId?: string }
  | { moduleId?: string; selection: StudySelection; reschedule?: boolean; section?: undefined; headingId?: undefined };

async function writeStudyData<T>(command: string, args: Record<string, unknown>, permit?: WritePermit) {
  const result = await writeCards<T>(command, args, permit);
  void queryClient.invalidateQueries({ queryKey: dueCountsKey });
  return result;
}

export function setCardState(cardIds: string[], edits: CardStateEdit[]) {
  return writeStudyData<CardStateUndoToken>('set_card_state', { cardIds, edits });
}

export function undoCardState(token: CardStateUndoToken, allowPartial?: boolean) {
  return writeStudyData<CardStateUndoToken | null>('undo_card_state', { token, allowPartial });
}

export const CARD_UNDO_SUPERSEDED = "Kept the newer change.";

export type CardBrowserReceipt = { id: string; changes: number };

export function editCardsInBrowser(cardIds: string[], edits: CardStateEdit[], discard: string[]) {
  return writeStudyData<CardBrowserReceipt | null>('set_card_browser_state', { cardIds, edits, discard });
}

export function undoCardsInBrowser(id: string) {
  return writeStudyData<CardBrowserReceipt>('undo_card_browser_state', { id });
}

/** Copy tags to the already indexed, fresh IDs of a duplicated note. */
export function copyCardTags(copies: Record<string, string>) {
  return writeStudyData<void>('copy_card_tags', { copies });
}

export function browseCards(query: BrowseCardsQuery = {}, now = Date.now()) {
  return call<BrowseCardsPage>('browse_cards', { query, now });
}

export function listTags(moduleId?: string) {
  return call<TagCount[]>('list_tags', { moduleId });
}

export function cardHistory(cardId: string) {
  return call<CardHistory>('card_history', { cardId });
}

export const studyOptionsKey = [...dueCountsKey, "study-options"];

export function getStudyOptions() {
  return call<StudyOptionsSnapshot>('study_options');
}

export function setStudyOptions(moduleId: null, patch: Partial<GlobalStudyOptions>): Promise<void>;
export function setStudyOptions(moduleId: string, patch: Partial<StudyOptions>, inherit?: (keyof StudyOptions)[]): Promise<void>;
export function setStudyOptions(moduleId: string | null, patch: Partial<GlobalStudyOptions>, inherit?: (keyof StudyOptions)[]) {
  return writeStudyData<void>('set_study_options', { moduleId, patch, inherit });
}

type AnkiDefaultsUndo = Partial<Record<keyof GlobalStudyOptions, { previous: unknown; revision: string }>>;

export function applyAnkiStudyDefaults(permit?: WritePermit) {
  return writeStudyData<AnkiDefaultsUndo>('apply_anki_study_defaults', {}, permit);
}

export function undoAnkiStudyDefaults(previous: AnkiDefaultsUndo) {
  return writeStudyData<void>("undo_anki_study_defaults", { previous });
}

export function studyDay(now = Date.now()) {
  return call<StudyDay>('study_day', { now });
}

export function studySelectionCount(moduleId: string | undefined, selection: StudySelection, now = Date.now()) {
  return call<number>("study_selection_count", { moduleId, selection, now });
}

export function previewExtraNewCards(moduleId: string | undefined, count: number, createdAtCutoff: number | null, now = Date.now()) {
  return call<number>("preview_extra_new_cards", { moduleId, count, createdAtCutoff, now });
}

export function extendNewCards(moduleId: string | null, count: number, now?: number): Promise<void>;
export function extendNewCards(moduleId: string | null, count: number, now: number, session: { createdAtCutoff: number | null }): Promise<string[]>;
export function extendNewCards(moduleId: string | null, count: number, now = Date.now(), session?: { createdAtCutoff: number | null }) {
  return writeStudyData<void | string[]>("extend_new_cards", {
    moduleId, count, now, forSession: !!session, createdAtCutoff: session?.createdAtCutoff,
  });
}
