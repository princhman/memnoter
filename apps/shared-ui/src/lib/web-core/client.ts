import { STORAGE_IN_USE, type BinaryCommand, type Operation, type Reply, type Request } from "./protocol";

const events = new EventTarget();
const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
let sequence = 0;
let worker: Worker | undefined;
let failure: Error | undefined;
let starting: Promise<{ preview: boolean }> | undefined;

function getWorker() {
  if (failure) throw failure;
  if (worker) return worker;
  const next = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "memnoter-core" });
  function fail(error: Error) {
    failure = error;
    next.terminate();
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }
  next.addEventListener("error", event => fail(new Error(event.message || "Could not load the browser core.")));
  next.addEventListener("messageerror", () => fail(new Error("Could not read a browser core response.")));
  next.addEventListener("message", (event: MessageEvent<Reply>) => {
    const reply = event.data;
    if (reply.kind === "event") {
      events.dispatchEvent(new CustomEvent(reply.event, { detail: reply.payload }));
      return;
    }
    const request = pending.get(reply.id);
    pending.delete(reply.id);
    if (reply.kind === "error") request?.reject(reply.code === STORAGE_IN_USE
      ? new DOMException(reply.message, STORAGE_IN_USE) : new Error(reply.message));
    else request?.resolve(reply.value);
  });
  return worker = next;
}

async function request<T>(operation: Operation, transfer: Transferable[] = []): Promise<T> {
  const transport = getWorker();
  const id = ++sequence;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: value => resolve(value as T), reject });
    try {
      transport.postMessage({ ...operation, id } satisfies Request, transfer);
    } catch (error) {
      pending.delete(id);
      reject(error);
    }
  });
}

export function startWebCore() {
  return starting ??= request<{ preview: boolean }>({ kind: "init" });
}

export function webCoreCall<T>(command: string, args: object = {}) {
  return request<T>({ kind: "call", command, args });
}

// Transfer whole buffers whose callers have relinquished ownership. Copy
// partial views so unrelated bytes stay in the page.
export function webCoreBinaryCall<T>(args: BinaryCommand, input: Uint8Array[]) {
  const bytes = input.map(chunk => chunk.buffer instanceof ArrayBuffer && chunk.byteLength === chunk.buffer.byteLength
    ? chunk : chunk.slice());
  const transfer = new Set(bytes.map(chunk => chunk.buffer as ArrayBuffer));
  return request<T>({ kind: "binary-call", args, bytes }, [...transfer]);
}

export function readWebFile(path: string) {
  return request<Uint8Array<ArrayBuffer>>({ kind: "read", path });
}

export function writeWebFile(path: string, bytes: Uint8Array) {
  return request<void>({ kind: "write", path, bytes });
}

export function exportWebBackup(allowMissing: boolean) {
  return request<Uint8Array<ArrayBuffer> | { missingFiles: number }>({ kind: "export-backup", allowMissing });
}

export function restoreWebBackup(file: File) {
  return request<void>({ kind: "restore-backup", file });
}

export function listenToWebCore<T>(event: string, handler: (event: { event: string; id: number; payload: T }) => void) {
  const wrapped = (message: Event) => handler({ event, id: 0, payload: (message as CustomEvent<T>).detail });
  events.addEventListener(event, wrapped);
  return () => events.removeEventListener(event, wrapped);
}
