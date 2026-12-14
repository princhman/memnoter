import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { presentationWorkersAvailable } from "./worker-support";
import type { PresentationSaveRequest, PresentationSaveResponse } from "./save-protocol";

// Only the engine may serialize XML: imported timing provenance lives in private
// weak collections. Unchanged XML is cached there; the worker receives bytes only.
export function backgroundPresentationSave(editor: PptxEditorInstance) {
  let worker: Worker | null = null;
  let sequence = 0;
  let disposed = false;
  let stopWarming: (() => void) | undefined;
  const pending = new Map<number, { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> }>();
  const fail = (error: Error) => {
    worker?.terminate(); worker = null;
    for (const request of pending.values()) { clearTimeout(request.timeout); request.reject(error); }
    pending.clear();
  };
  const start = () => {
    if (worker) return worker;
    const next = new Worker(new URL("./save.worker.ts", import.meta.url), { type: "module" });
    next.onerror = event => { event.preventDefault(); fail(new Error(event.message || "Background save failed")); };
    next.onmessage = (event: MessageEvent<PresentationSaveResponse>) => {
      const response = event.data; const request = pending.get(response.id); if (!request) return;
      clearTimeout(request.timeout); pending.delete(response.id);
      if (response.ok) request.resolve(response.bytes); else request.reject(new Error(response.error));
      if (disposed && pending.size === 0) { next.terminate(); worker = null; }
    };
    worker = next; return next;
  };
  const saveOnMainThread = (): ArrayBuffer | null => {
    const bytes = editor.save();
    return bytes ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : null;
  };
  return {
    activate() { disposed = false; stopWarming ??= warmDuringIdle(editor); },
    async save(): Promise<ArrayBuffer | null> {
      if (!presentationWorkersAvailable()) return saveOnMainThread();
      try {
        const entries = editor.prepareSave(); if (!entries) return null;
        const request: PresentationSaveRequest = { id: ++sequence, entries: [...entries].map(([name, bytes]) => [name, new Uint8Array(bytes)]) };
        const next = start();
        return await new Promise<ArrayBuffer>((resolve, reject) => {
          const timeout = setTimeout(() => fail(new Error("Background save timed out")), 15000);
          pending.set(request.id, { resolve, reject, timeout });
          try { next.postMessage(request, request.entries.map(([, bytes]) => bytes.buffer)); }
          catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
        });
      } catch {
        // Includes CSP, unsupported workers, a worker crash, and ZIP errors.
        return saveOnMainThread();
      }
    },
    dispose() { disposed = true; stopWarming?.(); stopWarming = undefined; if (pending.size === 0) { worker?.terminate(); worker = null; } },
  };
}

function warmDuringIdle(editor: PptxEditorInstance) {
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let idle: number | undefined;
  let revision = -1;
  let warmed = -1;
  let activity = performance.now();
  let iterator: IterableIterator<void> | undefined;
  let captured = -1;
  const schedule = () => {
    if (disposed || timer !== undefined || idle !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (typeof requestIdleCallback === "function") idle = requestIdleCallback(() => { idle = undefined; step(); });
      else step();
    }, 50);
  };
  const step = () => {
    const state = editor.snapshot();
    if (disposed || state.status !== "ready" || (state.pendingSlides ?? 0) > 0) return;
    if (performance.now() - activity < 250 || editor.hasPendingComposition()) { schedule(); return; }
    iterator ??= editor.warmSaveCache();
    if (captured < 0) captured = state.revision;
    const until = performance.now() + 8;
    try {
      do {
        if (iterator.next().done) { warmed = captured; captured = -1; iterator = undefined; break; }
      } while (performance.now() < until);
    } catch {
      // Warming is optional; the normal save still validates and serializes itself.
      iterator = undefined; captured = -1; warmed = state.revision;
    }
    if (iterator || warmed !== editor.snapshot().revision) schedule();
  };
  const changed = () => {
    const state = editor.snapshot();
    if (state.status !== "ready") { iterator?.return?.(); iterator = undefined; captured = -1; warmed = -1; }
    if (state.revision !== revision) { revision = state.revision; activity = performance.now(); }
    if (state.status === "ready" && (state.pendingSlides ?? 0) === 0 && warmed !== state.revision) schedule();
  };
  const unsubscribe = editor.subscribe(changed); changed();
  return () => { disposed = true; unsubscribe(); clearTimeout(timer); if (idle !== undefined) cancelIdleCallback(idle); iterator?.return?.(); };
}
