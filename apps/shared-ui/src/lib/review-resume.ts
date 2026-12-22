import { useSyncExternalStore } from "react";
import type { ParsedLocation } from "@tanstack/react-router";
import type { ReviewSession } from "./review-session";

declare module "@tanstack/react-router" {
  interface HistoryState {
    returnTo?: "cards" | "review";
    reviewHome?: { index: number; module?: string };
  }
}

export type ReviewSearch = {
  module?: string;
  today?: true;
  part?: true;
  section?: string[];
  heading?: string;
  cardStudy?: string;
};

export function inReviewSession(search: ReviewSearch) {
  return !!(search.today || search.part || search.section || search.cardStudy);
}

export function reviewSessionKey({ module, part, section, heading, cardStudy }: ReviewSearch) {
  return JSON.stringify([module, part, section, heading, cardStudy]);
}

// Keep the card and undo history while its home or note is open.
const parked = new Map<string, ReviewSession>();
const listeners = new Set<() => void>();

function subscribeParked(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function parkReview(session: ReviewSession, scope: ReviewSearch) {
  const key = reviewSessionKey(scope);
  parked.delete(key);
  if (session.getSnapshot().card) parked.set(key, session);
  if (parked.size > 8) {
    const first = parked.keys().next();
    if (!first.done) parked.delete(first.value);
  }
  for (const listener of listeners) listener();
}

export function clearParkedReview(scope: ReviewSearch) {
  if (parked.delete(reviewSessionKey(scope))) for (const listener of listeners) listener();
}

export function parkedReview(scope: ReviewSearch) {
  return parked.get(reviewSessionKey(scope));
}

export function useParkedReview(scope: ReviewSearch) {
  return useSyncExternalStore(subscribeParked, () => parkedReview(scope));
}

export function reviewHomeState(location: ParsedLocation) {
  return location.pathname === "/review" && !inReviewSession(location.search)
    ? { index: location.state.__TSR_index, module: (location.search as ReviewSearch).module }
    : location.state.reviewHome;
}


export const REVIEW_SECTION_EVENT = "memnoter:review-section";

export function requestSectionReview(module: string, section: string[], heading?: string) {
  window.dispatchEvent(new CustomEvent<ReviewSearch>(REVIEW_SECTION_EVENT, {
    detail: { module, section, heading, part: true },
  }));
}
