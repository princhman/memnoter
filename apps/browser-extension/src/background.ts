// Saving runs here so that closing the popup does not cut it short.
import { Bridge, BridgeError } from "./bridge.ts";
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

async function save(request: SaveRequest): Promise<SaveResult> {
  const result: SaveResult = { reference: request.reference };
  const { token, port } = await chrome.storage.local.get<{ token?: string; port?: number }>(["token", "port"]);
  let bridge: Bridge;
  try {
    ({ bridge } = await Bridge.connect(token ?? "", port));
    result.reference ??= await bridge.addReference(request.moduleId, request.groupId, request.csl);
  } catch (error) {
    return { ...result, error: (error as Error).message };
  }
  if (!request.withPage) return result;
  try {
    const tab = await chrome.tabs.get(request.tabId);
    // Leave out ever smaller files until the page fits the bridge's limit.
    for (const max of [10 * MB, MB, 100 * 1024]) {
      const page = await capturePage(request.tabId, max);
      try {
        await bridge.addPage({
          referenceId: result.reference.id,
          snapshotHtml: page.snapshotHtml,
          readerHtml: page.readerHtml,
          byline: page.byline,
          title: request.csl.title ?? tab.title ?? "",
          url: tab.url ?? request.csl.URL ?? "",
        });
        result.missing = page.missing;
        return result;
      } catch (error) {
        if (!(error instanceof BridgeError && error.code === "payload_too_large") || max === 100 * 1024) throw error;
      }
    }
  } catch (error) {
    result.pageError = (error as Error).message;
  }
  return result;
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
