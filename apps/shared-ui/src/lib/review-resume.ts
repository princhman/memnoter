import { createStore, useSelector } from "@tanstack/react-store";
import { useEffect } from "react";
import type { ReviewSession } from "./review-session";

// A review left to edit its card's note. Coming back picks it up where it was,
// with its undo history. Going anywhere else drops it.
type ParkedReview = { session: ReviewSession; scope?: string; noteId: string };

const parkedReviewStore = createStore<ParkedReview | null>(null);

export function parkReview(review: ParkedReview) {
  parkedReviewStore.setState(() => review);
}

export function clearParkedReview() {
  parkedReviewStore.setState(() => null);
}

export function parkedReview(scope: string | undefined) {
  const parked = parkedReviewStore.state;
  return parked && parked.scope === scope ? parked : null;
}

export function useParkedReview(noteId: string | null | undefined) {
  return useSelector(parkedReviewStore, (parked) => parked?.noteId === noteId ? parked : null);
}

export function useExpireParkedReview(pathname: string) {
  const parked = useSelector(parkedReviewStore, (state) => state);
  useEffect(() => {
    if (parked && pathname !== "/review" && pathname !== `/${parked.noteId}`) clearParkedReview();
  }, [parked, pathname]);
}
