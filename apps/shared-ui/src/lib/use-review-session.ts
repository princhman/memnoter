import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useSelector } from '@tanstack/react-store';
import { appStore } from './store';
import { useCreatedAtCutoff } from './card-sync';
import { onCardsChanged } from './card-events';
import type { ReviewSource } from './card-state';
import { ReviewSession } from './review-session';
import { startOfDay, subscribeDay } from './day-clock';

export const reviewDay = () => startOfDay(Date.now());

export type PreparedReview = { session: ReviewSession; source?: ReviewSource; cutoff: number | null; day: number };

export function useReviewSession(prepared?: PreparedReview) {
  const [session] = useState(() => prepared?.session ?? new ReviewSession());
  const [source] = useState(() => prepared?.source);
  // Refresh the local cutoff consumers at midnight. The session tracks its study day.
  const day = useSyncExternalStore(subscribeDay, reviewDay);
  const cutoff = useCreatedAtCutoff();
  const loaded = useRef(prepared && { day: prepared.day, cutoff: prepared.cutoff });
  const learnAhead = useSelector(appStore, state => state.learnAhead);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => { session.setLearnAhead(learnAhead); }, [session, learnAhead]);
  useEffect(() => {
    if (!source || (loaded.current?.day === day && loaded.current.cutoff === cutoff)) return;
    loaded.current = { day, cutoff };
    void session.loadSource(source, cutoff);
  }, [session, cutoff, day, source]);
  useEffect(() => onCardsChanged(command => {
    // This session already applies its own grade and history writes.
    if (command !== 'review_card' && command !== 'undo_review') session.refresh();
  }), [session]);
  return { session, cutoff, day, ...state };
}
