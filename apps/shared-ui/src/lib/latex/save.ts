import type { LatexProject } from "./project";
import type { Batch } from "./save.worker";
import type { DocumentSaveResponse } from "../document-save-receiver";
export function projectSaver(bytes: Uint8Array, project: LatexProject, initial: { files: ReadonlyMap<string, string | Uint8Array>; main: string }) {
  const worker = new Worker(new URL("./save.worker.ts", import.meta.url), { type: "module" });
  worker.postMessage({ type: "source", bytes }); worker.postMessage({ type: "open" });
  let previous = new Map(initial.files), main = initial.main, version = 0, id = 0;
  let failure: Error | undefined;
  const pending = new Map<number, { resolve: (bytes: ArrayBuffer) => void; reject: (error: Error) => void }>();
  function fail(error: Error) { failure = error; for (const request of pending.values()) request.reject(error); pending.clear(); }
  worker.onerror = event => fail(new Error(event.message));
  worker.onmessage = (event: MessageEvent<DocumentSaveResponse>) => {
    if (event.data.type === "failed") { fail(new Error(event.data.message)); return; }
    pending.get(event.data.id)?.resolve(event.data.bytes); pending.delete(event.data.id);
  };
  return {
    save: () => {
      if (failure) return Promise.reject(failure);
      const changes: Batch["changes"] = [];
      for (const [path, value] of project.files) if (previous.get(path) !== value) changes.push([path, value]);
      for (const path of previous.keys()) if (!project.files.has(path)) changes.push([path, null]);
      if (changes.length || main !== project.mainFile) {
        version++; main = project.mainFile; previous = new Map(project.files);
        worker.postMessage({ type: "commit", batch: { version, main, changes } satisfies Batch });
      }
      const requestId = ++id;
      return new Promise<ArrayBuffer>((resolve, reject) => { pending.set(requestId, { resolve, reject }); worker.postMessage({ type: "save", id: requestId, version }); });
    },
    dispose: () => { worker.terminate(); fail(new Error("Project saver closed")); },
  };
}
