import { useEffect, useSyncExternalStore } from "react";
import type { ParsedLocation } from "@tanstack/react-router";
import { onCardsChanged } from "./card-events";
import type { ReviewSession } from "./review-session";

declare module "@tanstack/react-router" {
  interface HistoryState {
    returnTo?: "cards" | "review";
    reviewFromNote?: true;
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
const validating = new Map<string, symbol>();
const notify = () => { for (const listener of listeners) listener(); };

function subscribeParked(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function parkReview(session: ReviewSession, scope: ReviewSearch) {
  const key = reviewSessionKey(scope);
  validating.delete(key);
  parked.delete(key);
  if (session.resumeUntil()) parked.set(key, session);
  if (parked.size > 8) {
    const first = parked.keys().next();
    if (!first.done) parked.delete(first.value);
  }
  notify();
}

export function clearParkedReview(scope: ReviewSearch) {
  const key = reviewSessionKey(scope);
  validating.delete(key);
  if (parked.delete(key)) notify();
}

export function parkedReview(scope: ReviewSearch) {
  const session = parked.get(reviewSessionKey(scope));
  return session?.resumeUntil() ? session : undefined;
}

export async function validateParkedReview(scope: ReviewSearch) {
  const key = reviewSessionKey(scope);
  const session = parkedReview(scope);
  const end = session?.resumeUntil();
  if (!session || !end) return;
  const validation = Symbol();
  validating.set(key, validation);
  notify();
  try {
    await session.refresh();
  } finally {
    if (validating.get(key) === validation) {
      validating.delete(key);
      if (session.resumeUntil() !== end) parked.delete(key);
      notify();
    }
  }
}

export function useParkedReview({ module, today }: Pick<ReviewSearch, "module" | "today">) {
  const scope = { module, today };
  const key = reviewSessionKey(scope);
  const session = useSyncExternalStore(subscribeParked, () => validating.has(key) ? undefined : parkedReview(scope));
  const end = session?.resumeUntil();
  useEffect(() => onCardsChanged(() => { void validateParkedReview({ module, today }); }), [module, today]);
  useEffect(() => {
    if (!end) return;
    const expire = () => {
      if (!session?.resumeUntil()) clearParkedReview({ module, today });
    };
    const timer = setTimeout(expire, Math.max(0, end - Date.now()));
    window.addEventListener("focus", expire);
    return () => { clearTimeout(timer); window.removeEventListener("focus", expire); };
  }, [end, session, module, today]);
  return session;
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
