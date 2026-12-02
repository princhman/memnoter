import { capabilities, call } from "./backend.ts";
import { createStore } from "@tanstack/react-store";
import { IS_WINDOWS } from "./platform";
import { exclusiveWrite } from "./write-lifecycle";
import { check, type DownloadEvent } from "@tauri-apps/plugin-updater";

export type UpdateStatus =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "up-to-date" }
  | { state: "available"; version: string }
  // `progress` is a fraction, or null when the server doesn't send a size.
  | { state: "downloading"; version: string; progress: number | null }
  | { state: "ready"; version: string }
  | { state: "error"; message: string };

export const updateStore = createStore<UpdateStatus>({ state: "idle" });

// How long "up to date" stays visible before returning to idle.
const UP_TO_DATE_DURATION = 10_000;
// A manual check spins at least this long, so a quick answer still reads as a check.
const MIN_CHECK_DURATION = 1_000;

const delay = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

function showUpToDate() {
  const status: UpdateStatus = { state: "up-to-date" };
  updateStore.setState(() => status);
  window.setTimeout(() => {
    // Leave any newer status, such as a check started in the meantime.
    if (updateStore.state === status) updateStore.setState(() => ({ state: "idle" }));
  }, UP_TO_DATE_DURATION);
}

// Startup checks availability. A user action rechecks the feed and installs.
// On Windows the installer restarts the app after we finish saving.
export async function checkForUpdates({ manual = false } = {}) {
  const { state } = updateStore.state;
  if (state === "checking" || state === "downloading" || state === "ready" || (!manual && state === "available")) return;
  if (!capabilities.updates || (import.meta.env.DEV && !manual)) return;

  updateStore.setState(() => ({ state: "checking" }));
  let resource: Awaited<ReturnType<typeof check>> = null;
  try {
    const [update] = await Promise.all([
      import.meta.env.DEV ? null : check({ timeout: 10_000 }),
      manual ? delay(MIN_CHECK_DURATION) : null,
    ]);
    resource = update;
    if (!update) {
      if (manual) showUpToDate();
      else updateStore.setState(() => ({ state: "idle" }));
      return;
    }

    const { version } = update;
    if (!manual) {
      updateStore.setState(() => ({ state: "available", version }));
      return;
    }
    let total: number | undefined;
    let received = 0;
    updateStore.setState(() => ({ state: "downloading", version, progress: null }));
    const onDownload = (event: DownloadEvent) => {
      if (event.event === "Started") {
        total = event.data.contentLength;
      } else if (event.event === "Progress") {
        received += event.data.chunkLength;
        updateStore.setState(() => ({
          state: "downloading",
          version,
          progress: total ? Math.min(received / total, 1) : null,
        }));
      }
    };
    if (IS_WINDOWS) {
      await update.download(onDownload);
      await exclusiveWrite(async () => {
        await call("set_update_installing", { installing: true });
        try {
          await update.install();
        } finally {
          await call("set_update_installing", { installing: false });
        }
      }, { kind: "close" });
    } else {
      await update.downloadAndInstall(onDownload);
    }
    updateStore.setState(() => ({ state: "ready", version }));
  } catch (error) {
    if (!manual) {
      updateStore.setState(() => ({ state: "idle" }));
      return;
    }
    console.error("Update failed:", error);
    updateStore.setState(() => ({
      state: "error",
      message: error instanceof Error ? error.message : String(error),
    }));
  } finally {
    await resource?.close().catch(console.error);
  }
}

export const RESTART_REQUEST_EVENT = "memnoter:request-restart";

// Goes through the same unsaved-edits checks as Quit; see SaveStatus.
export function restartToUpdate() {
  window.dispatchEvent(new Event(RESTART_REQUEST_EVENT));
}
