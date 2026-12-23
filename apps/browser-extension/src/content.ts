// Injected into the page on demand. It only adds `__memnoter` to the
// extension's isolated world; the page cannot see or call it.
import { extract, type Extraction } from "./extract/index.ts";
import { capture } from "./snapshot/snapshot.ts";
import type { Capture } from "./types.ts";

export interface ContentApi {
  extract(): Extraction;
  /** Capture the page and hold the result; returns its sizes. */
  capture(maxResourceBytes: number): Promise<{ snapshot: number; reader: number; byline: string; missing: number } | { error: string }>;
  slice(part: "snapshotHtml" | "readerHtml", start: number, end: number): string;
  release(): void;
}

async function load(url: string): Promise<Blob | null | "gone"> {
  try {
    // From the page first: same-origin files keep their cookies and referrer.
    const response = await fetch(url, { cache: "force-cache", signal: AbortSignal.timeout(20000) });
    if (response.ok) return await response.blob();
    return response.status === 404 || response.status === 410 ? "gone" : null;
  } catch {
    if (!/^https?:/.test(url)) return null;
  }
  // Cross-origin without CORS: the service worker may read it.
  const reply: { data: string; type: string } | "gone" | null = await chrome.runtime.sendMessage({ type: "fetch", url });
  if (!reply || reply === "gone") return reply;
  const bytes = Uint8Array.from(atob(reply.data), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: reply.type });
}

let held: Capture | null = null;

const api: ContentApi = {
  extract: () => extract(document, location.href),
  async capture(maxResourceBytes) {
    try {
      held = await capture(load, maxResourceBytes);
    } catch (error) {
      // executeScript turns a rejection into an empty result, so say why.
      return { error: String((error as Error).message ?? error) };
    }
    return { snapshot: held.snapshotHtml.length, reader: held.readerHtml.length, byline: held.byline, missing: held.missing };
  },
  slice: (part, start, end) => held![part].slice(start, end),
  release: () => {
    held = null;
  },
};

// A second injection must not drop a capture that is still being read.
(globalThis as { __memnoter?: ContentApi }).__memnoter ??= api;
