import type { MetafileRequest, MetafileResponse } from './metafile-protocol';
type Pending = { resolve: (png: Uint8Array<ArrayBuffer> | null | undefined) => void; reject: (reason: Error) => void; cleanup: () => void };
let worker: Worker | null = null;
let sequence = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, Pending>();
function release() {
  if (pending.size) return;
  clearTimeout(idle);
  idle = setTimeout(() => { worker?.terminate(); worker = null; }, 30000);
}
function fail(reason: Error) {
  worker?.terminate(); worker = null; clearTimeout(idle);
  for (const request of pending.values()) { request.cleanup(); request.reject(reason); }
  pending.clear();
}
function start() {
  if (worker) return worker;
  const next = new Worker(new URL('./metafile.worker.ts', import.meta.url), { type: 'module' });
  next.onerror = event => { event.preventDefault(); fail(new Error(event.message || 'Metafile worker failed')); };
  next.onmessage = (event: MessageEvent<MetafileResponse>) => {
    const response = event.data, request = pending.get(response.id); if (!request) return;
    pending.delete(response.id); request.cleanup();
    if (response.ok) request.resolve(response.png); else request.reject(new Error(response.error));
    release();
  };
  worker = next; return next;
}
/** The engine owns picture caching and font generations. Worker copies never replace stored bytes. */
export function convertMetafileInWorker(bytes: Uint8Array, fonts: readonly Uint8Array[], signal?: AbortSignal): Promise<Uint8Array<ArrayBuffer> | null | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  return new Promise((resolve, reject) => {
    const next = start(); clearTimeout(idle);
    const id = ++sequence;
    const abort = () => {
      if (!pending.delete(id)) return;
      cleanup(); const message: MetafileRequest = { type: 'abort', id }; next.postMessage(message); resolve(undefined); release();
    };
    const timeout = setTimeout(() => fail(new Error('Metafile worker timed out')), 15000);
    const cleanup = () => { clearTimeout(timeout); signal?.removeEventListener('abort', abort); };
    pending.set(id, { resolve, reject, cleanup }); signal?.addEventListener('abort', abort, { once: true });
    const request: MetafileRequest = { type: 'convert', id, bytes, fonts };
    // Clone: these buffers still belong to the document and its font resolver.
    try { next.postMessage(request); } catch (error) { fail(error instanceof Error ? error : new Error(String(error))); }
  });
}
