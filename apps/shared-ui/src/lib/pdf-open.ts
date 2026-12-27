import type { DocumentRecord } from "./documents";
import type { loadReaderPdf } from "./pdf-loading";

type Task = Awaited<ReturnType<typeof loadReaderPdf>>;
type Pending = { id: string; contentId: string; task: Promise<Task>; timer: ReturnType<typeof setTimeout>; cancel: () => void };
let pending: Pending | undefined;

// A press may turn into a drag. Keep at most one unclaimed read, and transfer
// ownership of its worker to exactly one viewer after the click.
export function preparePdf(doc: DocumentRecord) {
  pending?.cancel();
  const controller = new AbortController();
  const task = import("./pdf-loading").then(({ loadReaderPdf }) => {
    controller.signal.throwIfAborted();
    return loadReaderPdf(doc.id, controller.signal);
  });
  const timer = setTimeout(cancel, 1500);
  function cancel() {
    clearTimeout(timer);
    if (pending?.task !== task) return;
    pending = undefined;
    controller.abort();
    void task.then(loading => loading.destroy()).catch(() => {});
  }
  pending = { id: doc.id, contentId: doc.contentId, task, timer, cancel };
  void task.then(loading => loading.promise).catch(cancel);
}

export function takePreparedPdf(doc: DocumentRecord) {
  if (!pending || pending.id !== doc.id || pending.contentId !== doc.contentId) return;
  const read = pending;
  pending = undefined;
  clearTimeout(read.timer);
  return read.task;
}
