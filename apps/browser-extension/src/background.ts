// Saving runs here so that closing the popup does not cut it short.
import { Bridge, BridgeError, type PageCopy } from "./bridge.ts";
import type { ContentApi } from "./content.ts";
import { enrich } from "./extract/crossref.ts";
import type { Added, Capture, CopyStatus, SaveAction, SaveRequest, SaveResult } from "./types.ts";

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
async function sendPage<T>(tabId: number, url: string, title: string, send: (copy: PageCopy) => Promise<T>) {
  for (const max of [10 * MB, MB, 100 * 1024]) {
    if ((await chrome.tabs.get(tabId)).url !== url) throw new Error("The page changed before it could be copied.");
    const { snapshotHtml, readerHtml, byline, missing } = await capturePage(tabId, max);
    try {
      return { reply: await send({ snapshotHtml, readerHtml, byline, title }), missing };
    } catch (error) {
      if (!(error instanceof BridgeError && error.code === "payload_too_large") || max === 100 * 1024) throw error;
    }
  }
  throw new BridgeError("payload_too_large");
}

/** Captures of one tab take turns: the content script holds one at a time. */
const captures = new Map<number, Promise<unknown>>();

/** Runs after the reply, so saving never waits for the capture. */
function later<T>(tabId: number, action: SaveAction, job: () => Promise<{ reply: T; missing: number }>): Promise<T | undefined> {
  const run = (captures.get(tabId) ?? Promise.resolve()).then(job).then(
    ({ reply, missing }) => {
      const left = missing ? ` ${missing} ${missing === 1 ? "file" : "files"} could not be included.` : "";
      tell(tabId, { type: "copy", tabId, action, state: "done", message: `${action === "page" ? "Page saved." : "Page copy saved."}${left}` });
      return reply;
    },
    (error: Error) => {
      tell(tabId, { type: "copy", tabId, action, state: "failed", message: `No page copy: ${error.message}` });
      return undefined;
    },
  );
  captures.set(tabId, run);
  return run;
}

/** To the popup, if it is open, and to the bubble in the page. */
function tell(tabId: number, status: CopyStatus) {
  chrome.runtime.sendMessage(status).catch(() => {});
  chrome.tabs.sendMessage(tabId, status).catch(() => {});
}

async function connect() {
  const { token, port } = await chrome.storage.local.get<{ token?: string; port?: number }>(["token", "port"]);
  return Bridge.connect(token ?? "", port);
}

async function save(request: SaveRequest): Promise<SaveResult & { pending?: Promise<string | undefined> }> {
  try {
    const { bridge } = await connect();
    const { action, tabId, moduleId, groupId, folderId, csl, text, copyable, update } = request;
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? csl.URL ?? "";
    const title = csl.title ?? tab.title ?? "";
    if (action === "page") {
      if (!update) {
        const documentId = await bridge.findPage({ moduleId, folderId, url });
        if (documentId) return { title, reused: true };
      }
      const pending = later(tabId, action, () =>
        sendPage(tabId, url, title, (copy) => bridge.addPage({ moduleId, folderId, update, csl, url, ...copy })),
      );
      return { title, copying: true, pending };
    }
    const reply = await bridge.reference({ moduleId, groupId, csl, url, text });
    const added: Added = reply.created ? { referenceId: reply.referenceId } : reply.quoted ? { quoteId: reply.quoteId! } : {};
    const result = { title: reply.title, quoted: !!reply.quoteId, added };
    if (reply.hasCopy && !update) return { ...result, reused: true };
    if (!copyable) return { ...result, noCopy: "This page can't be copied." };
    void later(tabId, action, () =>
      sendPage(tabId, url, title, (copy) => bridge.copyReference(reply.referenceId, { url, csl, ...copy })),
    );
    return { ...result, copying: true };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

type Place = { moduleId: string; groupId?: string; name: string };
type BubbleSave = { type: "bubble:reference" | "bubble:highlight"; text: string };

/** Where the bubble saves: the app's fixed place, else the last one used. */
async function places(bridge: Bridge) {
  const { modules, destinations } = await bridge.modules();
  const stored = await chrome.storage.local.get<{ moduleId?: string; groupId?: string }>(["moduleId", "groupId"]);
  const module = (id?: string) => modules.find((each) => each.id === id);
  const named = (moduleId: string, inner?: string) => [module(moduleId)!.name, inner].filter(Boolean).join(" / ");
  const lastModule = module(stored.moduleId) ?? modules[0];
  if (!lastModule) throw new Error("Create a module in Memnoter first.");

  const fixed = module(destinations?.reference?.moduleId);
  const referenceModule = fixed ?? lastModule;
  const wantedGroup = fixed ? destinations!.reference!.groupId : stored.groupId;
  const group = referenceModule.groups.find((each) => each.id === wantedGroup);
  const reference: Place = { moduleId: referenceModule.id, groupId: group?.id, name: named(referenceModule.id, group?.name) };

  const pageModule = module(destinations?.page?.moduleId) ?? lastModule;
  const folder = pageModule.folders.find((each) => each.id === destinations?.page?.folderId);
  return { reference, page: { moduleId: pageModule.id, folderId: folder?.id, name: named(pageModule.id, folder?.name) } };
}

/** What the last bubble action added, so Undo and Change can take it back. */
const bubbled = new Map<number, { added: Added; pending?: Promise<string | undefined> }>();

async function bubbleSave(tabId: number, { type, text }: BubbleSave) {
  try {
    const { bridge } = await connect();
    const where = await places(bridge);
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    const extraction = await inPage(tabId, () => (globalThis as unknown as { __memnoter: ContentApi }).__memnoter.extract(), []);
    const { csl } = extraction;
    const tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? csl.URL ?? "";
    const title = csl.title ?? tab.title ?? "";

    if (type === "bubble:highlight") {
      const { moduleId, folderId, name } = where.page;
      const reply = await bridge.highlight({ moduleId, folderId, url, text });
      const added: Added = reply.created ? { quoteId: reply.highlightId } : {};
      const pending = reply.documentId
        ? undefined
        : later(tabId, "page", () => sendPage(tabId, url, title, (copy) => bridge.addPage({ moduleId, folderId, csl, url, ...copy })));
      bubbled.set(tabId, { added, pending });
      return { place: name, copying: !reply.documentId };
    }

    const { moduleId, groupId, name } = where.reference;
    const result = await save({ type: "save", action: "reference", tabId, copyable: /html/.test(await contentType(tabId)), moduleId, groupId, csl, text });
    if (result.error) return { error: result.error };
    bubbled.set(tabId, { added: result.added! });
    // Change in the popup moves what was just saved.
    await chrome.storage.session.set({ [`change:${tabId}`]: { url, moduleId, groupId, added: result.added, name, text } });
    void enrich(extraction).then((better) => {
      if (JSON.stringify(better) !== JSON.stringify(csl)) return bridge.reference({ moduleId, csl: better, url });
    }).catch(() => {});
    return { place: name, title: result.title, copying: !!result.copying };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

const contentType = (tabId: number) => inPage(tabId, () => document.contentType, []);

async function takeBack(added: Added, pending?: Promise<string | undefined>) {
  const documentId = await pending;
  const { bridge } = await connect();
  await bridge.undo({ ...added, documentId: documentId ?? added.documentId });
}

async function bubbleUndo(tabId: number) {
  const last = bubbled.get(tabId);
  bubbled.delete(tabId);
  await chrome.storage.session.remove(`change:${tabId}`);
  if (!last) return {};
  try {
    await takeBack(last.added, last.pending);
    return {};
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/** Whether the bubble can show; the reason it can't is told once per session. */
async function bubbleReady() {
  let reason: string;
  try {
    const { status } = await connect();
    if (status.referencesEnabled) return { ready: true };
    reason = new BridgeError("references_disabled").message;
  } catch (error) {
    reason = (error as Error).message;
  }
  const { hinted } = await chrome.storage.session.get<{ hinted?: boolean }>("hinted");
  await chrome.storage.session.set({ hinted: true });
  return { ready: false, hint: hinted ? undefined : reason };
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
  const reply = (promise: Promise<unknown>) => {
    void promise.then(respond, (error: Error) => respond({ error: error.message }));
    return true;
  };
  if (message?.type === "fetch") return reply(fetchResource(message.url));
  // From the bubble in a page, always about that page.
  const tabId = sender.tab?.id;
  if (tabId !== undefined && !sender.url?.startsWith(chrome.runtime.getURL(""))) {
    if (message?.type === "bubble:ready") return reply(bubbleReady());
    if (message?.type === "bubble:reference" || message?.type === "bubble:highlight") return reply(bubbleSave(tabId, message));
    if (message?.type === "bubble:undo") return reply(bubbleUndo(tabId));
    // Fails where the browser only opens it from the toolbar.
    if (message?.type === "bubble:change") return reply(chrome.action.openPopup().then(() => ({})));
    return;
  }
  // Saving what the form says is for the popup only.
  if (message?.type === "save") return reply(save(message).then(({ pending: _, ...result }) => result));
  if (message?.type === "undo") return reply(takeBack(message.added).then(() => ({})));
});
