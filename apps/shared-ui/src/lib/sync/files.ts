// Moves images between this device and R2, encrypted, outside the log. Images
// never change once saved, so each is uploaded once and downloaded once.
// Uploads come from `sync_file_uploads`; downloads are the images other
// devices announced in the vault that this one lacks. Server deletions wait
// for the core to confirm that their tombstones were acknowledged.

import { call as invoke, isWebHost } from "@/lib/backend";
import type { FileType } from "@/lib/content";
import { readWebFile, webCoreBinaryCall } from "@/lib/web-core/client";
import { appFilePath } from "@/lib/web-core/protocol";
import { deleteObject, getObject, putObject, SyncApiError } from "./account";
import { MAX_FILE_BYTES, SYNC_CONTRACT } from "./protocol";
import { decryptBlob, encryptBlob, ENCRYPTED_BLOB_OVERHEAD } from "./crypto";

type MissingFile = { fileId: string; moduleId: string; fileType: string };

const RETRY_MS = 30_000;
const KICK_DELAY_MS = 1_000;

// Authenticated data for an image, so a blob cannot pass for another one.
const fileDoc = (fileId: string) => `${SYNC_CONTRACT.fileAadPrefix}${fileId}`;

export type FileSyncOptions = {
  generation: string;
  signal?: AbortSignal;
  server: string;
  token: string;
  key: CryptoKey;
  onStored: (moduleId: string, file: FileType) => void;
  onUnauthorized: () => void;
  onDownloading?: (downloading: boolean) => void;
  onUploadResult?: (error: string | null) => void;
  ownershipFence?: string;
  canTransfer?: () => boolean;
};

export function createFileSync({ generation, signal, server, token, key, onStored, onUnauthorized, onDownloading, onUploadResult, ownershipFence, canTransfer = () => true }: FileSyncOptions) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let running = true;
  let stoppedError: string | null = null;
  let draining: Promise<string | null> | null = null;
  let again = false;
  // Uploads run one batch at a time on their own queue, so a manual sync can
  // wait for them without waiting for deletes or downloads.
  let uploads: Promise<string | null> = Promise.resolve(null);
  let failed = false;
  let kickTimer: number | undefined;
  let retryTimer: number | undefined;
  // Images someone is looking at come first.
  const wanted = new Set<string>();
  // Downloads the server did not have yet; another device is still uploading.
  const notYet = new Set<string>();
  const notYetAttempts = new Map<string, number>();

  // Files are immutable. Keep the local copy and the pending upload, but
  // don't repeatedly load or encrypt a file that cannot fit on the server.
  const oversized = new Set<string>();
  async function upload(fileId: string) {
    const bytes = isWebHost() ? await readWebFile(appFilePath(await invoke<string>("resolve_card_image", { fileId })))
      : new Uint8Array((await invoke<{ bytes: number[] }>("read_file", { moduleId: "", fileId })).bytes);
    if (bytes.length + ENCRYPTED_BLOB_OVERHEAD > MAX_FILE_BYTES) {
      oversized.add(fileId);
      return;
    }
    const blob = await encryptBlob(key, fileDoc(fileId), bytes);
    await putObject(server, token, "files", fileId, blob, controller.signal, ownershipFence);
    if (!running) return;
    await invoke("sync_upload_done", { fileId, generation });
  }

  async function download(file: MissingFile) {
    const blob = await getObject(server, token, "files", file.fileId, controller.signal);
    if (!running) return;
    if (!blob) {
      notYet.add(file.fileId);
      notYetAttempts.set(file.fileId, Math.min(5, (notYetAttempts.get(file.fileId) ?? 0) + 1));
      return;
    }
    const bytes = await decryptBlob(key, fileDoc(file.fileId), blob);
    if (!running) return;
    const stored = isWebHost()
      ? await webCoreBinaryCall<FileType>({ command: "sync_store_file", generation, ...file }, [bytes])
      : await invoke<FileType>("sync_store_file", { generation, ...file, bytes: Array.from(bytes) });
    notYetAttempts.delete(file.fileId);
    wanted.delete(file.fileId);
    onStored(file.fileType === "application/pdf" ? "" : file.moduleId, stored);
  }

  async function attempt(fileId: string, task: () => Promise<void>) {
    try {
      await task();
      return null;
    } catch (error) {
      if (!running || controller.signal.aborted) return null;
      if (error instanceof SyncApiError && error.status === 410) {
        await invoke("sync_file_gone", { fileId, generation });
        wanted.delete(fileId);
        notYet.delete(fileId);
        return null;
      }
      if (error instanceof SyncApiError && error.status === 426) {
        stoppedError = error.message;
        running = false;
      } else if (error instanceof SyncApiError && error.status === 401) {
        running = false;
        onUnauthorized();
      } else {
        console.error("Image sync failed:", error);
        failed = true;
      }
      return error instanceof Error ? error.message : String(error);
    }
  }

  async function uploadPending(): Promise<string | null> {
    if (!canTransfer()) return null;
    let uploadError: string | null = null;
    for (const fileId of await invoke<string[]>("sync_pending_uploads", { generation })) {
      if (!running) break;
      const error = oversized.has(fileId) ? null : await attempt(fileId, () => upload(fileId));
      if (oversized.has(fileId)) {
        uploadError ??= `A file is saved only on this device. Its encrypted size exceeds the ${MAX_FILE_BYTES / 1024 / 1024} MiB sync limit.`;
      }
      if (error !== null) uploadError ??= `Image upload failed: ${error}`;
    }
    return uploadError ?? (running ? null : stoppedError);
  }

  function queueUploads(): Promise<string | null> {
    const next = uploads.then(uploadPending).catch(error =>
      `Image upload failed: ${error instanceof Error ? error.message : String(error)}`);
    uploads = next;
    return next.then(error => {
      if (uploads === next && !controller.signal.aborted) onUploadResult?.(error);
      return error;
    });
  }

  async function pass(): Promise<string | null> {
    failed = false;
    const uploadError = await queueUploads();
    for (const fileId of await invoke<string[]>("sync_pending_deletes", { generation })) {
      if (!running) return uploadError;
      await attempt(fileId, async () => {
        await deleteObject(server, token, fileId, controller.signal, ownershipFence);
        if (!running) return;
        await invoke("sync_delete_done", { fileId, generation });
      });
    }
    notYet.clear();
    const missing = await invoke<MissingFile[]>("sync_missing_files", { generation });
    const pending = new Set(missing.map(file => file.fileId));
    for (const id of notYetAttempts.keys()) if (!pending.has(id)) notYetAttempts.delete(id);
    missing.sort((a, b) => Number(wanted.has(b.fileId)) - Number(wanted.has(a.fileId)));
    if (running && missing.length) onDownloading?.(true);
    for (const file of missing) {
      if (!running) return uploadError;
      await attempt(file.fileId, () => download(file));
    }
    if (running && (failed || notYet.size > 0)) {
      window.clearTimeout(retryTimer);
      const delay = notYet.size > 0
        ? Math.min(...[...notYet].map(id => Math.min(RETRY_MS, 2_000 * 2 ** ((notYetAttempts.get(id) ?? 1) - 1))))
        : RETRY_MS;
      retryTimer = window.setTimeout(() => void run(), delay);
    }
    return uploadError;
  }

  async function drain() {
    let uploadError: string | null = null;
    try {
      do {
        again = false;
        const error = await pass();
        uploadError ??= error;
      } while (again && running);
      return uploadError;
    } catch (error) {
      console.error("Image sync failed:", error);
      return uploadError ?? `Image sync failed: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      onDownloading?.(false);
      draining = null;
    }
  }

  function run() {
    if (!running || !canTransfer()) return Promise.resolve(null);
    if (draining) {
      again = true;
      return draining;
    }
    draining = drain();
    return draining;
  }

  return {
    // Something may need uploading or downloading.
    kick() {
      window.clearTimeout(kickTimer);
      kickTimer = window.setTimeout(() => void run(), KICK_DELAY_MS);
    },
    runNow() {
      window.clearTimeout(kickTimer);
      void run();
    },
    checkUploads() {
      if (!running) onUploadResult?.(stoppedError);
      else void queueUploads();
    },
    flushUploads() {
      window.clearTimeout(kickTimer);
      if (stoppedError || !running) return Promise.resolve(stoppedError);
      const uploaded = queueUploads();
      void run();
      return uploaded;
    },
    // An image on screen is missing: fetch it before the others.
    request(fileId: string) {
      if (wanted.has(fileId)) return;
      wanted.add(fileId);
      void run();
    },
    stop() {
      running = false;
      controller.abort();
      signal?.removeEventListener("abort", abort);
      window.clearTimeout(kickTimer);
      window.clearTimeout(retryTimer);
      return Promise.all([draining, uploads]);
    },
  };
}

export type FileSync = ReturnType<typeof createFileSync>;
