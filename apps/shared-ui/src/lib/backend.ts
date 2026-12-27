import { queryClient } from "./query-client";
import { IS_MAC, IS_IOS, IS_WINDOWS } from "./platform.ts";
import { FILE_SCHEME, type NativeEvent, type NativeEvents } from "../editor-host/protocol.ts";
import { invoke, convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { listenToWebCore, webCoreBinaryCall, webCoreCall, writeWebFile } from "./web-core/client";
import { isWebCredentialCommand, webCredentialCall } from "./web-core/credentials";
import { webFileUrl } from "./web-core/files";
import { appFilePath } from "./web-core/protocol";
import { hasWebShell, isWebShellCommand, setWebShellCoreCall, webShellCall } from "./web-shell";

type NativeMessage = { kind: "call"; id: string; command: string; args: object } |
  NativeEvent;
type Handler = (event: { event: string; id: number; payload: unknown }) => void;

declare global {
  interface Window {
    webkit?: { messageHandlers?: { memnoter?: { postMessage(message: NativeMessage): void } } };
    __MEMNOTER_ONBOARDING_SANDBOX__?: boolean;
    __memnoterBridge: {
      resolve(id: string, resultJson: unknown): void;
      reject(id: string, message: string): void;
      emit(event: string, payloadJson: unknown): void;
    };
  }
}

export const isTauri = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export function desktopWindowLabel(): string | null {
  if (!isTauri()) return null;
  try {
    return getCurrentWindow().label ?? "main";
  } catch {
    return "main";
  }
}
export const isOnboardingSandbox = () => isTauri() && window.__MEMNOTER_ONBOARDING_SANDBOX__ === true;
export const isSecondaryWindow = () => desktopWindowLabel()?.startsWith("note-") ?? false;
export const windowViewStorage = () => isSecondaryWindow() ? sessionStorage : localStorage;
export const isNativeHost = () => typeof window !== "undefined" && !isTauri() && !!window.webkit?.messageHandlers?.memnoter;
export const isWebHost = () => typeof window !== "undefined" && !isTauri() && !isNativeHost()
  && !import.meta.env?.VITE_MARKETING_DEMO;
if (isWebHost()) setWebShellCoreCall(webCoreCall, writeWebFile, webCoreBinaryCall);
let sequence = 0;
const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void }>();
const listeners = new Map<string, Set<Handler>>();

// Values are decoded JSON values, never JSON text. Install before the first call.
function installBridge() {
  window.__memnoterBridge = {
    resolve(id, value) {
      const request = pending.get(id);
      pending.delete(id);
      request?.resolve(value);
    },
    reject(id, message) {
      const request = pending.get(id);
      pending.delete(id);
      request?.reject(new Error(message));
    },
    emit(event, payload) {
      for (const handler of [...(listeners.get(event) ?? [])]) {
        try { handler({ event, payload, id: 0 }); }
        catch (error) { console.error("Native event handler failed", error); }
      }
    },
  };
}
if (typeof window !== "undefined") installBridge();

export async function call<T>(command: string, args?: object): Promise<T> {
  if (isTauri() && !IS_MAC && (command === "edit_drawing" || command === "drawing_committed")) {
    if (!args || !("moduleId" in args) || typeof args.moduleId !== "string" || !("imageId" in args) || typeof args.imageId !== "string") throw new Error("Missing drawing owner");
    const request = { moduleId: args.moduleId, imageId: args.imageId,
      sourceId: "sourceId" in args && typeof args.sourceId === "string" ? args.sourceId : null,
      displayLabel: "displayLabel" in args && typeof args.displayLabel === "string" ? args.displayLabel : undefined };
    if (command === "drawing_committed") {
      const { acknowledgeDraft } = await import("./portable-draft");
      return await acknowledgeDraft(request, "draftId" in args && typeof args.draftId === "string" ? args.draftId : null) as T;
    }
    const { openPortableDrawing } = await import("../components/portable-drawing");
    return await openPortableDrawing(request) as T;
  }
  const result = await dispatchCall<T>(command, args);
  if (["question_bank_edit", "worksheet_attempt_create", "worksheet_attempt_finish", "worksheet_attempt_delete", "worksheet_answer_document_save", "worksheet_answer_save", "worksheet_canvas_save"].includes(command) && args && "moduleId" in args) {
    void queryClient.invalidateQueries({ queryKey: ["content", args.moduleId] });
  }
  return result;
}

async function dispatchCall<T>(command: string, args?: object): Promise<T> {
  if (isWebHost()) {
    if (isWebCredentialCommand(command)) return await webCredentialCall(command, args ?? {}) as T;
    if (isWebShellCommand(command)) return webShellCall<T>(command, args);
    return webCoreCall<T>(command, args);
  }
  if (!isNativeHost()) {
    const shell = command.startsWith("plugin:") || ["set_update_installing", "open_window", "show_main_settings", "request_desktop_file", "primary_window_ready", "confirm_window_close", "cancel_window_exit", "request_restart", "confirm_exit", "confirm_restart", "set_editor_history", "pick_pdfs", "pick_documents", "pick_local_backup_folder", "pick_import_folder", "pick_import_image_folder", "read_import_images", "pick_anki_package", "close_anki_package", "edit_drawing", "drawing_committed", "convert_ink", "edit_handwriting", "handwriting_committed", "check_spelling", "add_to_dictionary", "spelling_languages", "set_spelling_language", "recording_status", "recording_configure", "recording_download", "recording_cancel_download", "recording_delete_model", "recording_start", "recording_stop", "recording_take_saved", "recording_progress", "recording_retry", "recording_cut", "recording_wav", "recording_seconds", "recording_close_asked", "recording_stop_and_close"].includes(command);
    return (shell ? invoke<T>(command, args as Record<string, unknown> | undefined)
      : invoke<T>("core", { command, args: args ?? {} })).catch(error => {
        throw new Error(typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error));
      });
  }
  return new Promise<T>((resolve, reject) => {
    const id = String(++sequence);
    pending.set(id, { resolve: value => resolve(value as T), reject });
    try {
      window.webkit!.messageHandlers!.memnoter!.postMessage({ kind: "call", id, command, args: args ?? {} });
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export async function listen<T>(event: string, handler: (event: { event: string; id: number; payload: T }) => void): Promise<() => void> {
  const label = desktopWindowLabel();
  if (label !== null) return tauriListen<T>(event, handler, { target: { kind: "WebviewWindow", label } });
  if (isWebHost()) return listenToWebCore(event, handler);
  if (!isNativeHost()) return () => {};
  const handlers = listeners.get(event) ?? new Set<Handler>();
  listeners.set(event, handlers);
  const wrapped: Handler = value => handler({ ...value, payload: value.payload as T });
  handlers.add(wrapped);
  return () => {
    handlers.delete(wrapped);
    if (!handlers.size) listeners.delete(event);
  };
}

export function postNativeEvent<K extends keyof NativeEvents>(event: K, ...args: null extends NativeEvents[K] ? [payload?: NativeEvents[K]] : [payload: NativeEvents[K]]) {
  if (isNativeHost()) window.webkit!.messageHandlers!.memnoter!.postMessage({ kind: "event", event, payload: args[0] ?? null } as NativeEvent);
}

export function fileUrl(path: string): string {
  if (isWebHost()) return webFileUrl(path);
  if (!isNativeHost()) return convertFileSrc(path);
  // All current consumers use FileType.path: <app data>/files/<file id>.
  // Relative files/<id> receipts are accepted too; arbitrary paths are rejected.
  return `${FILE_SCHEME}://localhost/${appFilePath(path).split("/").map(encodeURIComponent).join("/")}`;
}

export const capabilities = {
  get drawing() { return isTauri() || (isWebHost() && hasWebShell()); },
  get worksheetDrawing() { return isTauri() || isNativeHost() || (isWebHost() && hasWebShell()); },
  get nativeViewState() { return isNativeHost(); },
  get nativeMenu() { return isTauri() && IS_MAC && !isOnboardingSandbox(); },
  get nativeHistory() { return isTauri() && !isOnboardingSandbox(); },
  get updates() { return isTauri() && !isSecondaryWindow() && !isOnboardingSandbox(); },
  get localBackup() { return isTauri() && !isSecondaryWindow() && !isOnboardingSandbox(); },
  get folderImport() { return isTauri() || (isWebHost() && hasWebShell()); },
  get windowControls() { return isTauri() && !isOnboardingSandbox(); },
  // WebView2 spell checks with the Windows checker, which the shell can ask.
  get spelling() { return isTauri() && IS_WINDOWS && !isOnboardingSandbox(); },
  get fullscreenLayout() { return IS_IOS && !isWebHost(); },
  get appVersion() { return isTauri(); },
  get appExit() { return isTauri(); },
};

export function openExternalLink(href: string) {
  if (isOnboardingSandbox()) return;
  if (isNativeHost()) { void call("open_external_link", { href }).catch(error => console.error("Failed to open link", error)); return; }
  if (!isTauri()) { window.open(href, "_blank", "noopener,noreferrer"); return; }
  void import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(href))
    .catch(error => console.error("Failed to open external link:", error));
}
