// Saving runs here so that closing the popup does not cut it short.
import { Bridge, BridgeError, type PageCopy } from "./bridge.ts";
import type { ContentApi } from "./content.ts";
import type { Capture, SaveRequest, SaveResult } from "./types.ts";

const MB = 1024 * 1024;
const CHUNK = 4 * MB;

async function inPage<Args extends unknown[], Result>(tabId: number, func: (...args: Args) => Result, args: Args): Promise<Awaited<Result>> {
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  if (injection?.result == null) throw new Error("The page could not be read. Reload it and try again.");
  return injection.result as Awaited<Result>;
}

async function capturePage(tabId: number, maxResourceBytes: number): Promise<Capture> {
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  const sizes = await inPage(tabId, (max: number) => (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.capture(max), [maxResourceBytes]);
  if ("error" in sizes) throw new Error(`The page could not be captured: ${sizes.error}`);
  // Large strings cross in pieces: one message cannot hold a whole page.
  const read = async (part: "snapshotHtml" | "readerHtml", length: number) => {
    const pieces: string[] = [];
    for (let start = 0; start < length; start += CHUNK) {
      pieces.push(
        await inPage(
          tabId,
          (part: "snapshotHtml" | "readerHtml", start: number, end: number) =>
            (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.slice(part, start, end),
          [part, start, start + CHUNK],
        ),
      );
    }
    return pieces.join("");
  };
  const snapshotHtml = await read("snapshotHtml", sizes.snapshot);
  const readerHtml = await read("readerHtml", sizes.reader);
  await chrome.scripting.executeScript({ target: { tabId }, func: () => (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.release() });
  return { snapshotHtml, readerHtml, byline: sizes.byline, missing: sizes.missing };
}

/** Sends the page's copy, leaving out ever smaller files until it fits the bridge's limit. */
async function sendPage<T>(tabId: number, title: string, send: (copy: PageCopy) => Promise<T>) {
  for (const max of [10 * MB, MB, 100 * 1024]) {
    const { snapshotHtml, readerHtml, byline, missing } = await capturePage(tabId, max);
    try {
      return { reply: await send({ snapshotHtml, readerHtml, byline, title }), missing };
    } catch (error) {
      if (!(error instanceof BridgeError && error.code === "payload_too_large") || max === 100 * 1024) throw error;
    }
  }
  throw new BridgeError("payload_too_large");
}

async function save(request: SaveRequest): Promise<SaveResult> {
  const { token, port } = await chrome.storage.local.get<{ token?: string; port?: number }>(["token", "port"]);
  try {
    const { bridge } = await Bridge.connect(token ?? "", port);
    const { action, tabId, moduleId, groupId, csl, text, copyable } = request;
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? csl.URL ?? "";
    const title = csl.title ?? tab.title ?? "";
    if (action === "page") {
      const { missing } = await sendPage(tabId, title, (copy) => bridge.addPage({ moduleId, csl, url, ...copy }));
      return { missing };
    }
    const reference = { moduleId, groupId, csl, url, text };
    let noCopy = "This page can't be copied.";
    if (copyable) {
      try {
        const { reply, missing } = await sendPage(tabId, title, (copy) => bridge.addReference({ ...reference, ...copy }));
        return { citationKey: reply.citationKey, quoted: !!reply.quoteId, missing };
      } catch (error) {
        // The bridge's own refusals stand; a page that can't be copied is still referenced.
        if (error instanceof BridgeError && error.code !== "payload_too_large") throw error;
        noCopy = (error as Error).message;
      }
    }
    const reply = await bridge.addReference(reference);
    return { citationKey: reply.citationKey, quoted: !!reply.quoteId, noCopy };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

async function fetchResource(url: string) {
  if (!/^https?:/.test(url)) return null;
  try {
    const response = await fetch(url, { credentials: "include", cache: "force-cache", signal: AbortSignal.timeout(20000) });
    // Larger than any limit the capture uses.
    if (response.status === 404 || response.status === 410) return "gone";
    if (!response.ok || Number(response.headers.get("content-length")) > 10 * MB) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 10 * MB) return null;
    let binary = "";
    for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
    return { data: btoa(binary), type: response.headers.get("content-type") ?? "" };
  } catch {
    return null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message?.type === "fetch") {
    void fetchResource(message.url).then(respond);
    return true;
  }
  // Saving is for the popup only, not for scripts running in pages.
  if (message?.type === "save" && sender.url?.startsWith(chrome.runtime.getURL(""))) {
    void save(message).then(respond);
    return true;
  }
});
