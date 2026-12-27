import { settled } from "@/lib/async-work";
import { onRemote as applyRemote, applyRemoteChanges, invalidateRemoteCollections, onFileStored, scheduleReindex, waitForRemoteReindex, cancelRemoteReindex, drainRemoteReindex, type ApplyResult } from "./apply-remote.ts";
// Runs cloud sync for the desktop and browser: owns the engine, adapts it to
// the core commands and folds remote changes into the caches
// the editor reads, exactly like a local save would.

import { call as invoke } from "@/lib/backend";
import { isWebHost, listen } from "@/lib/backend";
import { createStore } from "@tanstack/react-store";
import * as Y from "yjs";
import { webCoreBinaryCall } from "@/lib/web-core/client";
import { exclusiveWrite, assertWritable } from "@/lib/write-lifecycle";
import { saveQueue } from "@/lib/saves";
import { deleteSyncAccount, getObject, getVaultCapabilities, isTokenValid, putObject, requestOwnershipFence, wipeCloudData, SyncApiError, type SyncAccount } from "./account";
import { queryClient } from "@/lib/query-client";
import { dueCountsKey } from "@/lib/card-sync";
import { documentOwnershipMovesKey } from "@/lib/use-documents";
import { importKey } from "./crypto";
import { createFileSync, type FileSync } from "./files";
import { setSyncedFileHandler } from "./file-requests";
import { AUTH_PROTOCOL_PREFIX, SYNC_PROTOCOL, SYNC_CONTRACT } from "./protocol";
import {
  createSyncEngine,
  type BlobStore,
  type SyncEngine,
  type SyncSocket,
  type SyncState,
  type SyncStatus,
  type SyncStore,
} from "./engine";

export type SyncUiStatus = {
  account: Omit<SyncAccount, "key" | "token"> | null;
  loaded: boolean;
  offlinePreview: boolean;
  state: SyncState;
  error: string | null;
  lastSyncedAt: number | null;
  initialDownload: boolean;
  downloadingNotes: boolean;
  downloadingFiles: boolean;
  preparingCards: boolean;
  ownershipUpgrade: "available" | "pending" | null;
  ownershipQuarantined: boolean;
  signOutFailed: boolean;
};

export const syncStatusStore = createStore<SyncUiStatus>({
  account: null,
  loaded: false,
  offlinePreview: false,
  state: "idle",
  error: null,
  lastSyncedAt: null,
  initialDownload: false,
  downloadingNotes: false,
  downloadingFiles: false,
  preparingCards: false,
  ownershipUpgrade: null,
  ownershipQuarantined: false,
  signOutFailed: false,
});

export function syncDownloadLabel(status: SyncUiStatus) {
  if (status.state === "offline" || status.state === "error") return null;
  if (status.downloadingNotes) return "Downloading your notes…";
  if (status.downloadingFiles) return "Downloading your files…";
  return null;
}

type SyncStatusResponse = {
  generation: string;
  account: string | null;
  cursor: number;
  pending: number;
  offlinePreview?: boolean;
  ownershipFence?: string;
  ownershipQuarantined?: boolean;
};
let requestController: AbortController | null = null;
let engine: SyncEngine | null = null;
let fileSync: FileSync | null = null;
let activeAccount: SyncAccount | null = null;
let unlisten: (() => void) | null = null;
// Starting and stopping run one at a time, so two engines never overlap.
let transitions: Promise<unknown> = Promise.resolve();
let started: Promise<void> | null = null;
let draining: Promise<unknown> = Promise.resolve();

function serially<T>(task: () => Promise<T>): Promise<T> {
  const next = transitions.then(task, task);
  transitions = settled(next);
  return next;
}

function writesAllowed() {
  // A backup restore replaces the database; nothing may write meanwhile.
  assertWritable();
}

// The native iOS transport calls this to apply changes to the shared caches.
export function onRemote(result: ApplyResult) {
  applyRemote(result);
  if (result.filesChanged) fileSync?.kick();
}

function coreStore(generation: string, publish: (result: ApplyResult) => void): SyncStore {
  return {
    async cursor() {
      return (await invoke<SyncStatusResponse>("sync_status")).cursor;
    },
    async outbox(limitBytes) {
      const entries = await invoke<{ id: number; doc: string; bytes: number[] }[]>("sync_outbox", { limitBytes, generation });
      return entries.map((entry) => ({ ...entry, bytes: new Uint8Array(entry.bytes) }));
    },
    async ackOutbox(maxId) {
      await invoke("sync_ack", { maxId, generation });
      fileSync?.kick();
    },
    async applyRemote(entries, cursor) {
      writesAllowed();
      const result = isWebHost()
        ? await webCoreBinaryCall<ApplyResult>({
          command: "sync_apply", cursor, generation,
          entries: entries.map(({ seq, doc, bytes }) => ({ seq, doc, length: bytes.length })),
        }, entries.map(entry => entry.bytes))
        : await invoke<ApplyResult>("sync_apply", {
          entries: entries.map(({ seq, doc, bytes }) => ({ seq, doc, bytes: Array.from(bytes) })),
          cursor, generation,
        });
      publish(result);
    },
    async setCursor(cursor) {
      await invoke("sync_set_cursor", { cursor, generation });
    },
    async snapshot(doc) {
      const state = await invoke<number[] | null>("sync_snapshot", { doc, generation });
      return state ? new Uint8Array(state) : null;
    },
  };
}

function blobStore(account: SyncAccount, signal: AbortSignal, fence?: string): BlobStore {
  return {
    put: (id, blob) => putObject(account.server, account.token, "blobs", id, blob, signal, fence),
    async get(id) {
      const blob = await getObject(account.server, account.token, "blobs", id, signal);
      if (!blob) throw new Error("A synced change is missing from the server");
      return blob;
    },
  };
}

function socketUrl(server: string) {
  return `${server.replace(/\/+$/, "").replace(/^http/, "ws")}${SYNC_CONTRACT.paths.sync}`;
}

function browserSocket(account: SyncAccount, onUnauthorized: () => void, signal: AbortSignal) {
  return (): SyncSocket => {
    const ws = new WebSocket(socketUrl(account.server), [SYNC_PROTOCOL, `${AUTH_PROTOCOL_PREFIX}${account.token}`]);
    let opened = false;
    const socket: SyncSocket = {
      onopen: null,
      onmessage: null,
      onclose: null,
      send: (data) => ws.send(data),
      close: (code, reason) => {
        try {
          ws.close(code === undefined || code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000, reason);
        } catch {
          ws.close();
        }
      },
    };
    ws.onopen = () => {
      opened = true;
      socket.onopen?.();
    };
    ws.onmessage = (event) => {
      if (typeof event.data === "string") socket.onmessage?.(event.data);
    };
    ws.onclose = (event) => {
      socket.onclose?.(event.code, event.reason);
      // A refused handshake looks like any network failure; ask the server.
      if (!opened && !signal.aborted) {
        void isTokenValid(account.server, account.token, signal).then((valid) => {
          if (!valid) onUnauthorized();
        });
      }
    };
    return socket;
  };
}

function publicAccount(account: SyncAccount): SyncUiStatus["account"] {
  return { server: account.server, email: account.email, userId: account.userId };
}

async function readAccount(account: string | null): Promise<SyncAccount | null> {
  if (!account) return null;
  const identity = JSON.parse(account) as Pick<SyncAccount, "server" | "userId">;
  const secrets = await invoke<SyncAccount | null>("sync_credentials_load");
  if (!secrets || secrets.server !== identity.server || secrets.userId !== identity.userId) return null;
  return secrets;
}

function reportError(error: unknown) {
  syncStatusStore.setState(state => ({
    ...state, loaded: true, state: "error",
    error: error instanceof Error ? error.message : String(error),
  }));
}

// The normal reconnect handlers aren't installed until after the server
// confirms the ownership fence. Never start unfenced while waiting for it.
function retryWhenOnline() {
  const reconnect = () => {
    if (unlisten !== cancel) return;
    cancel();
    unlisten = null;
    void retrySync();
  };
  const timer = window.setTimeout(reconnect, 30_000);
  const cancel = () => {
    window.clearTimeout(timer);
    window.removeEventListener("online", reconnect);
  };
  window.addEventListener("online", reconnect);
  unlisten = cancel;
}

async function run(account: SyncAccount) {
  try {
    await startEngine(account);
  } catch (error) {
    // A failed reconciliation or subscription can leave partially initialized
    // workers. Preserve a scheduled reconnect if capability discovery failed.
    if (engine) await stopEngine();
    reportError(error);
    throw error;
  }
}

async function startEngine(account: SyncAccount) {
  await stopEngine();
  const local = await invoke<SyncStatusResponse>("sync_status");
  if (local.offlinePreview) throw new Error("This development preview is permanently offline.");
  const { generation } = local;
  const web = isWebHost();
  const firstDownload = web && local.cursor === 0;
  const controller = new AbortController();
  requestController = controller;
  activeAccount = account;
  syncStatusStore.setState((state) => ({
    ...state, account: publicAccount(account), loaded: true, ownershipUpgrade: null,
    state: "connecting", error: null, signOutFailed: false,
    ownershipQuarantined: local.ownershipQuarantined === true,
    ...(web ? { state: "connecting", error: null, initialDownload: firstDownload } : {}),
  }));
  const capabilities = await getVaultCapabilities(account, controller.signal).catch(error => {
    if (local.ownershipFence || local.ownershipQuarantined) {
      if (!(error instanceof SyncApiError) || error.status >= 500) retryWhenOnline();
      throw error;
    }
    // Older servers and offline devices can still attempt ordinary sync.
    return null;
  });
  const fence = capabilities?.fence;
  syncStatusStore.setState(state => ({
    ...state,
    ownershipUpgrade: capabilities?.pending ? "pending" : capabilities?.canEnable && !fence ? "available" : null,
  }));
  if (capabilities?.pending) throw new Error("Sync is waiting for pre-upgrade file transfers to finish.");
  if (local.ownershipFence && local.ownershipFence !== fence?.id) {
    throw new Error("The server did not confirm this device's PDF move upgrade. Sync is paused.");
  }
  if (fence) {
    try {
      await invoke("sync_prepare_ownership", { fence: fence.id, generation });
    } catch (error) {
      const { ownershipQuarantined } = await invoke<SyncStatusResponse>("sync_status");
      syncStatusStore.setState(state => ({ ...state, ownershipQuarantined: ownershipQuarantined === true }));
      throw error;
    }
  }
  const key = await importKey(account.key);
  let filesAllowed = !fence && !firstDownload;
  let replay: { modulesChanged: boolean; reviewsChanged: boolean; filesChanged: boolean; reindex: Set<string> } | null = null;
  function flushReplay() {
    const changes = replay;
    replay = null;
    if (changes) {
      for (const moduleId of changes.reindex) scheduleReindex(moduleId);
      if (syncStatusStore.state.preparingCards) {
        void waitForRemoteReindex().then(async () => {
          if (engine !== current || replay) return;
          await queryClient.invalidateQueries({ queryKey: dueCountsKey });
          if (engine === current && !replay) syncStatusStore.setState(state => ({ ...state, preparingCards: false }));
        });
      }
      return invalidateRemoteCollections(changes.modulesChanged, changes.reviewsChanged);
    }
  }
  const unauthorized = () => {
    if (engine !== current) return;
    stopEngine();
    syncStatusStore.setState((state) => ({ ...state, state: "error", error: "Sign in again to keep syncing." }));
  };
  // The log can catch up before the files it refers to. Publish success only
  // after the upload queue also clears, without blocking incoming messages.
  let logStatus: SyncStatus | undefined;
  const current = createSyncEngine({
    store: coreStore(generation, result => {
      if (!replay) {
        onRemote(result);
        return;
      }
      // Keep open editors current while publishing the collection lists only
      // once, after the last frame in this replay has landed.
      applyRemoteChanges(result, false, false);
      for (const { moduleId } of result.updates) replay.reindex.add(moduleId);
      for (const moduleId of result.deleted) replay.reindex.delete(moduleId);
      replay.modulesChanged ||= result.modulesChanged || result.deleted.length > 0;
      replay.reviewsChanged ||= result.reviewsChanged;
      replay.filesChanged ||= result.filesChanged;
    }),
    key,
    connect: browserSocket(account, unauthorized, controller.signal),
    blobs: blobStore(account, controller.signal, fence?.id),
    ownershipFence: fence?.id,
    onFenceChanged: () => { if (engine === current) void retrySync(); },
    onReplayEntries: web ? () => {
      if (replay) return;
      replay = { modulesChanged: false, reviewsChanged: false, filesChanged: false, reindex: new Set() };
      syncStatusStore.setState(state => ({
        ...state, downloadingNotes: true, preparingCards: state.initialDownload || state.preparingCards,
      }));
    } : undefined,
    onReady: fence || web ? async () => {
      if (fence) {
        await invoke("sync_ownership_ready", { fence: fence.id, head: fence.head, generation });
        void queryClient.invalidateQueries({ queryKey: documentOwnershipMovesKey });
      }
      if (web) {
        const filesChanged = replay?.filesChanged === true;
        await flushReplay();
        if (engine !== current) return;
        syncStatusStore.setState(state => ({
          ...state, initialDownload: false, downloadingNotes: false,
          downloadingFiles: filesChanged || state.downloadingFiles,
        }));
      }
      filesAllowed = true;
      if (web) fileSync?.runNow();
      else fileSync?.kick();
    } : undefined,
    onSignedOut: () => {
      if (engine === current) void signedOut("Signed out because the cloud data was deleted.");
    },
    merge: (updates) => Y.mergeUpdates(updates),
    onStatus: (status) => {
      if (engine !== current) return;
      const interrupted = status.state === "offline" || status.state === "error";
      if (interrupted) void flushReplay();
      const previous = logStatus;
      logStatus = status;
      if (status.state === "synced") {
        if (previous?.state !== "synced") {
          fileSync?.checkUploads();
          return;
        }
        // Remote entries update the timestamp. They don't resolve a local
        // upload failure or finish a batch that is still running.
        if (syncStatusStore.state.state !== "synced") return;
      }
      syncStatusStore.setState(state => ({
        ...state, ...status,
        downloadingNotes: interrupted ? false : state.downloadingNotes,
      }));
    },
  });
  engine = current;
  activeAccount = account;
  const files = createFileSync({
    signal: controller.signal,
    generation,
    server: account.server,
    token: account.token,
    key,
    onStored: onFileStored,
    onUploadResult: error => {
      if (engine !== current || logStatus?.state !== "synced") return;
      const status = logStatus;
      syncStatusStore.setState(state => error
        ? { ...state, state: "error", error }
        : { ...state, ...status });
    },
    onUnauthorized: unauthorized,
    onDownloading: web ? downloadingFiles => {
      if (engine === current && syncStatusStore.state.downloadingFiles !== downloadingFiles) {
        syncStatusStore.setState(state => ({ ...state, downloadingFiles }));
      }
    } : undefined,
    ownershipFence: fence?.id,
    canTransfer: () => filesAllowed,
  });
  fileSync = files;
  setSyncedFileHandler((fileId) => files.request(fileId));

  // Finish deletions interrupted by a crash before applying anything new.
  onRemote(await invoke<ApplyResult>("sync_reconcile", { generation }));

  const stopOutbox = await listen("sync-outbox", () => {
    current.nudge();
    files.kick();
  });
  const reconnect = () => {
    if (web && !navigator.onLine) return;
    current.reconnectNow();
    files.kick();
  };
  const offline = () => current.goOffline();
  const onVisible = () => document.visibilityState === "visible" && reconnect();
  window.addEventListener("online", reconnect);
  if (web) window.addEventListener("offline", offline);
  document.addEventListener("visibilitychange", onVisible);
  unlisten = () => {
    void flushReplay();
    stopOutbox();
    window.removeEventListener("online", reconnect);
    if (web) window.removeEventListener("offline", offline);
    document.removeEventListener("visibilitychange", onVisible);
  };
  current.start(web && !navigator.onLine);
  files.kick();
}

function stopEngine() {
  requestController?.abort();
  requestController = null;
  unlisten?.();
  unlisten = null;
  const current = engine;
  const files = fileSync;
  // Capture synchronous shutdown failures too, and still stop both workers.
  const workers = [draining, Promise.resolve().then(() => { current?.stop(); return current?.idle(); }),
    Promise.resolve().then(() => files?.stop())];
  engine = null;
  fileSync = null;
  setSyncedFileHandler(null);
  activeAccount = null;
  if (isWebHost()) syncStatusStore.setState(state => ({
    ...state, initialDownload: false, downloadingNotes: false, downloadingFiles: false, preparingCards: false,
  }));
  cancelRemoteReindex();
  draining = Promise.allSettled(workers).then(() => drainRemoteReindex());
  return draining;
}

// This device stops syncing and forgets its sync state; its notes stay.
async function signedOut(message: string | null) {
  try {
    await stopEngine();
    const { ownershipFence } = await invoke<SyncStatusResponse>("sync_status");
    await invoke("sync_disable");
    if (ownershipFence) void queryClient.invalidateQueries({ queryKey: documentOwnershipMovesKey });
    await invoke("sync_credentials_delete");
  } catch (error) {
    syncStatusStore.setState(state => ({
      ...state, state: "error", signOutFailed: true, lastSyncedAt: null,
      error: `Sync stopped. Could not finish signing out. ${error instanceof Error ? error.message : String(error)}`,
    }));
    return;
  }
  syncStatusStore.setState(() => ({
    account: null,
    loaded: true,
    offlinePreview: false,
    state: message ? "error" : "idle",
    error: message,
    lastSyncedAt: null,
    initialDownload: false,
    downloadingNotes: false,
    downloadingFiles: false,
    preparingCards: false,
    ownershipUpgrade: null,
    ownershipQuarantined: false,
    signOutFailed: false,
  }));
}

export function startSync() {
  started ??= serially(loadAndRun);
  return started;
}

async function loadAndRun() {
  try {
    const local = await invoke<SyncStatusResponse>("sync_status");
    if (local.offlinePreview) {
      await stopEngine();
      syncStatusStore.setState(state => ({ ...state, account: null, loaded: true, offlinePreview: true }));
      return;
    }
    const account = await readAccount(local.account);
    if (!account) {
      syncStatusStore.setState((state) => ({ ...state, loaded: true }));
      return;
    }
    await run(account);
  } catch (error) {
    console.error("Failed to start sync:", error);
    reportError(error);
  }
}

export function enableSync(account: SyncAccount) {
  return serially(async () => {
    account = { ...account, server: account.server.replace(/\/+$/, "") };
    const previous = await invoke<SyncStatusResponse>("sync_status");
    if (previous.offlinePreview) throw new Error("This development preview is permanently offline.");
    if (previous.account) {
      const identity = JSON.parse(previous.account) as Pick<SyncAccount, "server" | "userId">;
      if (identity.server !== account.server || identity.userId !== account.userId) await invoke("sync_disable");
    }
    const capabilities = await getVaultCapabilities(account);
    if (capabilities?.pending) throw new Error("Sync is waiting for pre-upgrade file transfers to finish.");
    const identity = JSON.stringify({ server: account.server, userId: account.userId });
    await invoke("sync_credentials_save", { account });
    if (capabilities?.fence && !(await invoke<SyncStatusResponse>("sync_status")).account) {
      await invoke("sync_enable_fenced", { account: identity, fence: capabilities.fence.id });
    } else {
      await invoke("sync_enable", { account: identity });
    }
    try {
      await run(account);
    } catch (error) {
      if (!isWebHost() || !syncStatusStore.state.account) throw error;
      syncStatusStore.setState(state => ({
        ...state, state: "error", error: error instanceof Error ? error.message : String(error),
      }));
    }
  });
}

export function enableSyncedPdfMoves() {
  return serially(async () => {
    const account = activeAccount;
    if (!account) throw new Error("Sign in to enable PDF moves.");
    try {
      await exclusiveWrite(async () => {
        await stopEngine();
        const { generation } = await invoke<SyncStatusResponse>("sync_status");
        await invoke("sync_ownership_preflight", { generation });
        const { fence } = await requestOwnershipFence(account);
        if (!fence) throw new Error("The server did not confirm the PDF move upgrade. Try again.");
        await invoke("sync_prepare_ownership", { fence: fence.id, generation });
      });
    } finally {
      await loadAndRun();
    }
  });
}

// Stops syncing this device. Its notes stay; the cloud copy is untouched.
export function disableSync() {
  return serially(() => signedOut(null));
}

// Only delete the identity shown in the confirmation, even if another
// transition ran while the dialog was open. Both actions keep local notes.
export function deleteCloudData(confirmed: NonNullable<SyncUiStatus["account"]>, scope: "cloud" | "account") {
  return serially(async () => {
    const account = activeAccount;
    if (!account || account.userId !== confirmed.userId || account.server !== confirmed.server) {
      throw new Error("The signed-in account changed. Close this dialog and try again.");
    }
    const local = await invoke<SyncStatusResponse>("sync_status");
    if (local.ownershipQuarantined || syncStatusStore.state.signOutFailed || activeAccount !== account) {
      throw new Error("Sync is paused. Resolve the sync error before deleting data.");
    }
    // Deletion closes every socket. Stop ours first so its disconnect handler
    // cannot clear credentials before the server finishes the request.
    await stopEngine();
    try {
      if (scope === "account") await deleteSyncAccount(account.server, account.token);
      else await wipeCloudData(account.server, account.token);
    } catch (error) {
      await loadAndRun();
      throw error;
    }
    await signedOut(null);
  });
}

export function retrySync() {
  return serially(loadAndRun);
}

export function syncNow() {
  return serially(async () => {
    if (!syncStatusStore.state.account || syncStatusStore.state.signOutFailed) return;
    if (!await saveQueue.flush()) {
      syncStatusStore.setState((state) => ({ ...state, error: "Could not save pending edits. Try syncing again." }));
      return;
    }
    if (!engine) await loadAndRun();
    const files = fileSync;
    engine?.syncNow(files ? () => files.flushUploads() : undefined);
  });
}

// Serialize the entire restore with account transitions. Stop producers before
// exclusiveWrite suspends saves, then drain already-started work before swapping.
export function restoreBackup(source: string | (() => Promise<void>)) {
  return serially(async () => {
    try {
      await stopEngine();
      await exclusiveWrite(async () => {
        if (typeof source === "string") await invoke("restore_backup", { id: source });
        else await source();
        saveQueue.clear();
      }, { kind: "restore" });
    } finally {
      await loadAndRun();
    }
  });
}
