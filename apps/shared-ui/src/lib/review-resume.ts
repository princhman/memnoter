import { useEffect } from "react";
import type { ReviewSession } from "./review-session";

// Which review a history entry goes back to. Its header offers the way back.
declare module "@tanstack/react-router" {
  interface HistoryState {
    returnTo?: "cards" | "review";
    reviewIndex?: number;
  }
}

// A review left for its note, Cards or Statistics. Going back picks it up,
// with its undo history. Going anywhere else drops it.
type ReviewScope = { module?: string; cardStudy?: string };
let parked: (ReviewScope & { session: ReviewSession }) | null = null;

export function parkReview(session: ReviewSession, { module, cardStudy }: ReviewScope) {
  parked = { session, module, cardStudy };
}

export function clearParkedReview() {
  parked = null;
}

export function parkedReview(scope: ReviewScope) {
  return parked && parked.module === scope.module && parked.cardStudy === scope.cardStudy ? parked.session : undefined;
}

export function useExpireParkedReview(pathname: string, returnTo: string | undefined) {
  useEffect(() => {
    if (pathname !== "/review" && returnTo !== "review") clearParkedReview();
  }, [pathname, returnTo]);
}
