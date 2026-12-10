import type { DocxEditorRef } from "@stll/folio-react";
import type { WordSaveRequest, WordSaveResponse } from "./word-save-protocol";

const yieldToInput = () => new Promise<void>(resolve => setTimeout(resolve, 0));

// The worker parses its own source captures, then follows the same committed
// operations as the editor. Private OOXML provenance never crosses a message.
export function backgroundWordSave(instance: DocxEditorRef, source: Uint8Array, password?: string) {
  const editor = instance.getEditor();
  if (!editor) return null;
  let worker: Worker;
  try { worker = new Worker(new URL("./word-save.worker.ts", import.meta.url), { type: "module" }); }
  catch { return null; }
  let version = 0;
  let nextId = 0;
  let failure: Error | undefined;
  let disposed = false;
  let opened = false;
  let stopObserving = () => {};
  const commits: WordSaveRequest[] = [];
  const pending = new Map<number, { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void; timeout: ReturnType<typeof setTimeout> }>();
  const send = (request: WordSaveRequest, transfer: Transferable[] = []) => worker.postMessage(request, transfer);
  const fail = (error: Error) => {
    failure = error; stopObserving(); commits.length = 0;
    for (const request of pending.values()) { clearTimeout(request.timeout); request.reject(error); }
    pending.clear(); worker.terminate();
  };
  worker.onerror = event => { event.preventDefault(); fail(new Error(event.message || "Background save failed.")); };
  worker.onmessage = (event: MessageEvent<WordSaveResponse>) => {
    const response = event.data;
    if (response.type === "failed") { fail(new Error(response.message)); return; }
    const request = pending.get(response.id);
    if (request) { clearTimeout(request.timeout); request.resolve(response.bytes); pending.delete(response.id); }
    if (disposed && pending.size === 0) worker.terminate();
  };
  const observer = editor.observeCanonicalSaves(batch => {
    if (failure || disposed) return;
    version = batch.version;
    const request: WordSaveRequest = { type: "commit", batch: { opId: batch.opId, ops: batch.ops, version } };
    try { if (opened) send(request); else commits.push(request); }
    catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  });
  if (!observer) { worker.terminate(); return null; }
  stopObserving = observer.dispose;
  const ready = (async () => {
    // Transfer small owned chunks; a multi-megabyte package never gets cloned
    // by one postMessage on the main thread. Edits arriving here stay ordered.
    for (let offset = 0; offset < source.byteLength; offset += 262144) {
      if (failure || disposed) return;
      const bytes = source.slice(offset, offset + 262144);
      send({ type: "source", bytes }, [bytes.buffer]);
      await yieldToInput();
    }
    if (failure || disposed) return;
    send({ type: "open", password });
    for (const request of commits) send(request);
    commits.length = 0;
    opened = true;
  })().catch(error => fail(error instanceof Error ? error : new Error(String(error))));
  return {
    async save() {
      await ready;
      if (failure) throw failure;
      if (disposed) throw new Error("The document was closed.");
      const capturedVersion = version;
      const id = ++nextId;
      const result = new Promise<ArrayBuffer>((resolve, reject) => {
        const timeout = setTimeout(() => fail(new Error("Background save timed out.")), 15_000);
        pending.set(id, { resolve, reject, timeout });
      });
      try { send({ type: "save", id, version: capturedVersion }); }
      catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
      const bytes = await result;
      if (observer.isCurrent(capturedVersion)) instance.markSaved(capturedVersion);
      return bytes;
    },
    dispose() {
      observer.dispose(); disposed = true;
      if (pending.size === 0) worker.terminate();
    },
  };
}
