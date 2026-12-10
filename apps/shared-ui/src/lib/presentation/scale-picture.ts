let worker: Worker | undefined;
let sequence = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
const pending = new Map<number, { resolve: (bytes: Uint8Array<ArrayBuffer> | null) => void; timer: ReturnType<typeof setTimeout> }>();
function stop() {
  worker?.terminate(); worker = undefined; clearTimeout(idle);
  for (const job of pending.values()) { clearTimeout(job.timer); job.resolve(null); }
  pending.clear();
}
/** Display copies only. The package's buffers are never transferred. */
export function scalePictureInWorker(bytes: Uint8Array, mime: string, width: number, height: number): Promise<Uint8Array<ArrayBuffer> | null> {
  return new Promise(resolve => {
    try {
      if (!worker) {
        worker = new Worker(new URL('./scale-picture.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = event => { event.preventDefault(); stop(); };
        worker.onmessage = (event: MessageEvent<{ id: number; buffer: ArrayBuffer | null }>) => {
          const job = pending.get(event.data.id); if (!job) return;
          pending.delete(event.data.id); clearTimeout(job.timer);
          job.resolve(event.data.buffer ? new Uint8Array(event.data.buffer) : null);
          if (!pending.size) idle = setTimeout(stop, 30000);
        };
      }
      clearTimeout(idle);
      const id = ++sequence;
      pending.set(id, { resolve, timer: setTimeout(stop, 15000) });
      const copy = bytes.slice();
      worker.postMessage({ id, bytes: copy, mime, width, height }, [copy.buffer]);
    } catch { stop(); resolve(null); }
  });
}
