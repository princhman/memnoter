import { PPTX_ZIP_LIMITS, readZip, type ZipLimits } from '@pptx-editor.dev/core/store';
import { presentationWorkersAvailable } from './worker-support';
import type { OpenRequest, OpenResponse, ZipResult } from './open-protocol';
let worker: Worker | undefined;
let sequence = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const warmed = new WeakSet<Uint8Array>();
const prepared = new WeakMap<Uint8Array, Promise<ZipResult>>();
const pending = new Map<number, { resolve: (result: ZipResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
function stop(error = new Error('Presentation open worker stopped')) {
  worker?.terminate(); worker = undefined; clearTimeout(idle);
  for (const job of pending.values()) { clearTimeout(job.timer); job.reject(error); }
  pending.clear();
}
export function warmOpenWorker() {
  if (!worker) {
    worker = new Worker(new URL('./open.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = event => { event.preventDefault(); stop(new Error(event.message || 'Presentation open worker failed')); };
    worker.onmessage = (event: MessageEvent<OpenResponse>) => {
      const job = pending.get(event.data.id); if (!job) return;
      pending.delete(event.data.id); clearTimeout(job.timer);
      performance.mark('pptx:worker-inflate-end', { detail: { elapsed: event.data.elapsed } });
      job.resolve(event.data.result);
      if (!pending.size) stop();
    };
  }
  clearTimeout(idle);
  if (!pending.size) idle = setTimeout(() => stop(), 30000);
  return worker;
}
/** All entries finish validation and inflation before this resolves. Never detach stored bytes. */
export function readPresentationZip(bytes: Uint8Array, limits: ZipLimits): Promise<ZipResult> {
  if (!presentationWorkersAvailable()) return Promise.resolve(readZip(bytes, limits));
  const ready = limits === PPTX_ZIP_LIMITS ? prepared.get(bytes) : undefined;
  if (ready) { prepared.delete(bytes); return ready; }
  if (limits === PPTX_ZIP_LIMITS) warmed.add(bytes);
  return inflate(bytes, limits);
}
/** Session bytes are immutable; retain one validated result only until the editor takes it. */
export function preloadPresentationBytes(bytes: Uint8Array) {
  if (!presentationWorkersAvailable() || warmed.has(bytes)) return;
  warmed.add(bytes);
  const result = inflate(bytes, PPTX_ZIP_LIMITS);
  prepared.set(bytes, result);
  void result.catch(() => { prepared.delete(bytes); warmed.delete(bytes); });
}
function inflate(bytes: Uint8Array, limits: ZipLimits): Promise<ZipResult> {
  return new Promise((resolve, reject) => {
    try {
      const next = warmOpenWorker(); clearTimeout(idle);
      const id = ++sequence;
      pending.set(id, { resolve, reject, timer: setTimeout(() => stop(new Error('Presentation open timed out')), 30000) });
      const copy = bytes.slice();
      performance.mark('pptx:worker-inflate-start');
      const request: OpenRequest = { id, bytes: copy, limits };
      next.postMessage(request, [copy.buffer]);
    } catch (error) { stop(); reject(error instanceof Error ? error : new Error(String(error))); }
  });
}
