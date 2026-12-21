import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { onCardsChanged } from "@/lib/card-events";
import { browseCards, listTags, type BrowseCard, type BrowseCardsQuery } from "@/lib/card-state";
import { queryClient } from "@/lib/query-client";
import { CARD_PAGE_SIZE, ROW_HEIGHT } from "./card-browser-state";

const EMPTY: string[] = [];
const EMPTY_TAGS: never[] = [];

// Keep cached windows valid even when a card is edited from its note or
// Review and the user returns with Back.
const stopInvalidating = onCardsChanged(() => {
  void queryClient.invalidateQueries({ queryKey: ["card-browser"] });
});
import.meta.hot?.dispose(stopInvalidating);

export function useBrowseCards(query: BrowseCardsQuery, top: number, height: number, focused?: string) {
  const snapshot = useQuery({
    queryKey: ["card-browser", "snapshot", query],
    queryFn: () => browseCards({ ...query, includeIds: true, limit: CARD_PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: 60_000,
    gcTime: 60_000,
    structuralSharing: false,
  });
  const ids = snapshot.data?.ids ?? EMPTY;
  const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - 8);
  const end = Math.min(ids.length, Math.ceil((top + height) / ROW_HEIGHT) + 8);
  const positions = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids]);
  const windowStart = Math.max(1, Math.floor(first / CARD_PAGE_SIZE));
  const windowEnd = Math.min(Math.floor((ids.length - 1) / CARD_PAGE_SIZE), Math.floor(Math.max(first, end - 1) / CARD_PAGE_SIZE) + 1);
  const chunks = Array.from({ length: Math.max(0, windowEnd - windowStart + 1) }, (_, index) => windowStart + index);
  const focusedPos = focused === undefined ? undefined : positions.get(focused);
  const selectionChunk = focusedPos === undefined ? -1 : Math.floor(focusedPos / CARD_PAGE_SIZE);
  if (selectionChunk > 0 && !chunks.includes(selectionChunk)) chunks.push(selectionChunk);

  const windows = useQueries({
    queries: chunks.map(chunk => ({
      queryKey: ["card-browser-rows", query, snapshot.dataUpdatedAt, chunk],
      queryFn: () => browseCards({ cardIds: ids.slice(chunk * CARD_PAGE_SIZE, (chunk + 1) * CARD_PAGE_SIZE) }),
      enabled: !snapshot.isPlaceholderData,
      staleTime: Infinity,
      gcTime: 60_000,
      retry: false,
    })),
  });
  const cards = new Map<string, BrowseCard>();
  for (const card of snapshot.data?.cards ?? []) cards.set(card.id, card);
  for (const result of windows) for (const card of result.data?.cards ?? []) cards.set(card.id, card);
  return { snapshot, ids, positions, first, end, cards, failedWindow: windows.some(result => result.isError) };
}

export function useBrowserTags(moduleId?: string) {
  return useQuery({
    queryKey: ["card-browser", "tags", moduleId],
    queryFn: () => listTags(moduleId),
    staleTime: Infinity,
  }).data ?? EMPTY_TAGS;
}

export function useCardSearchText(text: string) {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (settled === text) return;
    const timer = window.setTimeout(() => setSettled(text), 120);
    return () => window.clearTimeout(timer);
  }, [text, settled]);
  return text === "" ? text : settled;
}
