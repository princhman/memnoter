import type { BoardItem } from "../linear/items";
import { cloudflareStore } from "../store/backend";
import { BOARD_TTL_MS, REFRESH_LEASE_MS } from "./ttl";

export interface Snapshot {
  items: BoardItem[];
  at: number;
}

export interface Cached {
  snapshot: Snapshot | null;
  generation: number;
  /** Someone else is already rebuilding it, so the old one will do. */
  refreshing: boolean;
}

// The Durable Object shares one snapshot between Worker instances. Node keeps it here.
let local: Snapshot | null = null;
let localGeneration = 0;
let localRefreshUntil = 0;

export async function readSnapshot(): Promise<Cached> {
  const store = cloudflareStore();
  if (!store) {
    const refreshing = localRefreshUntil > Date.now();
    if (!refreshing && local && Date.now() - local.at >= BOARD_TTL_MS) {
      localRefreshUntil = Date.now() + REFRESH_LEASE_MS;
    }
    return { snapshot: local, generation: localGeneration, refreshing };
  }
  const response = await store.fetch("https://installation/board");
  if (!response.ok) throw new Error("Unable to read the board cache");
  return (await response.json()) as Cached;
}

/** Ignored when something changed while the snapshot was being built. */
export async function writeSnapshot(snapshot: Snapshot, generation: number) {
  const store = cloudflareStore();
  if (!store) {
    if (generation === localGeneration) local = snapshot;
    localRefreshUntil = 0;
    return;
  }
  await store.fetch(`https://installation/board?generation=${generation}`, {
    method: "PUT",
    body: JSON.stringify(snapshot),
  });
}

export async function invalidateBoard() {
  const store = cloudflareStore();
  if (!store) {
    local = null;
    localGeneration++;
    localRefreshUntil = 0;
    return;
  }
  await store.fetch("https://installation/board", { method: "DELETE" });
}
