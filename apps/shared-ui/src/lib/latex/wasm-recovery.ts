import type { SiglumCompiler } from "@siglum/engine";

// A superseded run normally finishes by itself. Past this, TeX is looping or
// a download has stalled, and the next document would wait behind it.
const ABANDONED_RUN_MS = 20_000;

/** Siglum 0.2.2 gives up on a slow run but leaves its worker running. That
 * worker never answers again if TeX loops, and if it does finish late its
 * result is taken for the next run's. Replacing the worker avoids both; the
 * compiled module and the cached bundles are reused. */
function replaceWorker(compiler: SiglumCompiler, reason: unknown) {
  const pending = [compiler.pendingCompile, compiler.pendingFormat] as ({ reject(reason: unknown): void } | null | undefined)[];
  Object.assign(compiler, { pendingCompile: null, pendingFormat: null });
  compiler.terminate();
  for (const request of pending) request?.reject(reason);
}

/** Runs one compile and leaves the engine usable whatever happens to it.
 * `task` gets a signal that also ends its downloads when the run is given up. */
export async function runRecoverably<T>(compiler: SiglumCompiler, signal: AbortSignal, task: (signal: AbortSignal) => Promise<T>, abandonedMs = ABANDONED_RUN_MS): Promise<T> {
  signal.throwIfAborted();
  const run = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const superseded = () => {
    run.abort(signal.reason);
    timer = setTimeout(() => replaceWorker(compiler, signal.reason), abandonedMs);
  };
  signal.addEventListener("abort", superseded, { once: true });
  try {
    return await task(run.signal);
  } catch (error) {
    run.abort(error);
    // TeX errors are ordinary results, so a rejection means the engine failed.
    // The engine timeout can beat the replacement timer after a late abort.
    const timedOut = error instanceof Error && error.message === "Compilation timeout";
    if (timedOut || !signal.aborted) replaceWorker(compiler, error);
    if (timedOut) {
      throw new Error("LaTeX did not finish within 2 minutes. Check the source for a command that repeats without end, then recompile.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", superseded);
  }
}
