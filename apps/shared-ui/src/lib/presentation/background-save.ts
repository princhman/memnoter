import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { PresentationSaveRequest, PresentationSaveResponse } from "./save-protocol";

// The engine repairs an immutable snapshot on a quiet session save. XML and ZIP
// serialization run in a worker with owned binary copies, never canonical buffers.
export function backgroundPresentationSave(editor: PptxEditorInstance) {
  let worker: Worker | null = null;
  let sequence = 0;
  let disposed = false;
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
  return {
    activate() { disposed = false; },
    async save(): Promise<ArrayBuffer | null> {
      try {
        const entries = editor.prepareSave(); if (!entries) return null;
        const request: PresentationSaveRequest = { id: ++sequence, parts: [...entries].map(([name, part]) => [name, part.kind === "binary" ? { ...part, bytes: new Uint8Array(part.bytes) } : { ...part, xml: part.xml }]) };
        const next = start();
        return await new Promise<ArrayBuffer>((resolve, reject) => {
          const timeout = setTimeout(() => fail(new Error("Background save timed out")), 15000);
          pending.set(request.id, { resolve, reject, timeout });
          try { next.postMessage(request, request.parts.flatMap(([, part]) => part.kind === "binary" && part.bytes.buffer instanceof ArrayBuffer ? [part.bytes.buffer] : [])); }
          catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
        });
      } catch {
        // Includes CSP, unsupported workers, a worker crash, and ZIP errors.
        const bytes = editor.save();
        return bytes ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : null;
      }
    },
    dispose() { disposed = true; if (pending.size === 0) { worker?.terminate(); worker = null; } },
  };
}
