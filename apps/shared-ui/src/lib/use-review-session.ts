import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSelector } from '@tanstack/react-store';
import { appStore } from './store';
import { useCreatedAtCutoff } from './card-sync';
import { onCardsChanged } from './card-events';
import type { ReviewSource } from './card-state';
import { ReviewSession } from './review-session';
import { startOfDay, subscribeDay } from './day-clock';

const currentDay = () => startOfDay(Date.now());

export function useReviewSession(moduleId?: string, autoLoad = true, source?: ReviewSource, resumed?: ReviewSession) {
  const [session] = useState(() => resumed ?? new ReviewSession());
  // Refresh the local cutoff consumers at midnight. The session tracks its study day.
  const day = useSyncExternalStore(subscribeDay, currentDay);
  const cutoff = useCreatedAtCutoff();
  const learnAhead = useSelector(appStore, state => state.learnAhead);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  useEffect(() => { session.setLearnAhead(learnAhead); }, [session, learnAhead]);
  useEffect(() => {
    if (!autoLoad) return;
    if (source) void session.loadSource(source, cutoff);
    else void session.load(moduleId, cutoff);
  }, [session, moduleId, cutoff, autoLoad, day, source]);
  useEffect(() => onCardsChanged(command => {
    // This session already applies its own grade and history writes.
    if (command !== 'review_card' && command !== 'undo_review') session.refresh();
  }), [session]);
  return { session, cutoff, day, ...state };
}
