import { keepPreviousData, queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { parseCardSearch } from "@/lib/card-search";
import { onCardsChanged } from "@/lib/card-events";
import { browseCards, listTags, type BrowseCard, type BrowseCardsQuery } from "@/lib/card-state";
import { queryClient } from "@/lib/query-client";
import { CARD_PAGE_SIZE, ROW_HEIGHT, getCardBrowserView, type CardBrowserView } from "./card-browser-state";

const EMPTY: string[] = [];
const EMPTY_TAGS: never[] = [];

// Keep cached windows valid even when a card is edited from its note or
// Review and the user returns with Back.
const stopInvalidating = onCardsChanged(() => {
  void queryClient.invalidateQueries({ queryKey: ["card-browser"] });
});
import.meta.hot?.dispose(stopInvalidating);

export function cardBrowseQuery(view: Pick<CardBrowserView, "filters" | "sort" | "descending">, terms: BrowseCardsQuery["terms"], moduleId?: string, cardIds?: string[]): BrowseCardsQuery {
  return { ...view.filters, moduleId, cardIds, sort: view.sort, descending: view.descending, terms };
}

function snapshotQuery(query: BrowseCardsQuery) {
  return queryOptions({
    queryKey: ["card-browser", "snapshot", query],
    queryFn: () => browseCards({ ...query, includeIds: true, limit: CARD_PAGE_SIZE }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    refetchInterval: 60_000,
    gcTime: 60_000,
    structuralSharing: false,
  });
}

export const INITIAL_GRID_HEIGHT = 700;

function rowWindow(ids: string[], top: number, height: number, focusedPos?: number) {
  const first = Math.max(0, Math.floor(top / ROW_HEIGHT) - 8);
  const end = Math.min(ids.length, Math.ceil((top + height) / ROW_HEIGHT) + 8);
  const windowStart = Math.max(1, Math.floor(first / CARD_PAGE_SIZE));
  const windowEnd = Math.min(Math.floor((ids.length - 1) / CARD_PAGE_SIZE), Math.floor(Math.max(first, end - 1) / CARD_PAGE_SIZE) + 1);
  const chunks = Array.from({ length: Math.max(0, windowEnd - windowStart + 1) }, (_, index) => windowStart + index);
  const selectionChunk = focusedPos === undefined ? -1 : Math.floor(focusedPos / CARD_PAGE_SIZE);
  if (selectionChunk > 0 && !chunks.includes(selectionChunk)) chunks.push(selectionChunk);
  return { first, end, chunks };
}

function rowQuery(query: BrowseCardsQuery, ids: string[], updatedAt: number, chunk: number) {
  return queryOptions({
    queryKey: ["card-browser-rows", query, updatedAt, chunk],
    queryFn: () => browseCards({ cardIds: ids.slice(chunk * CARD_PAGE_SIZE, (chunk + 1) * CARD_PAGE_SIZE) }),
    staleTime: Infinity,
    gcTime: 60_000,
    retry: false,
  });
}

export async function prepareCardBrowser(moduleId?: string, scope?: string, cardIds?: string[]) {
  const view = getCardBrowserView(scope);
  const query = cardBrowseQuery(view, parseCardSearch(view.text).terms, moduleId, cardIds);
  const options = snapshotQuery(query);
  const snapshot = await queryClient.fetchQuery(options).catch(() => undefined);
  const updatedAt = queryClient.getQueryState(options.queryKey)?.dataUpdatedAt;
  const ids = snapshot?.ids;
  if (!ids?.length || updatedAt === undefined || (!view.top && !view.details)) return;
  const focusedPos = view.details && view.focused ? ids.indexOf(view.focused) : undefined;
  const { chunks } = rowWindow(ids, view.top, INITIAL_GRID_HEIGHT, focusedPos);
  await Promise.all(chunks.map(chunk => queryClient.prefetchQuery(rowQuery(query, ids, updatedAt, chunk))));
}

export function useBrowseCards(query: BrowseCardsQuery, top: number, height: number, focused?: string) {
  const snapshot = useQuery(snapshotQuery(query));
  const ids = snapshot.data?.ids ?? EMPTY;
  const positions = useMemo(() => new Map(ids.map((id, index) => [id, index])), [ids]);
  const { first, end, chunks } = rowWindow(ids, top, height, focused === undefined ? undefined : positions.get(focused));

  const windows = useQueries({
    queries: chunks.map(chunk => ({
      ...rowQuery(query, ids, snapshot.dataUpdatedAt, chunk),
      enabled: !snapshot.isPlaceholderData,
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
