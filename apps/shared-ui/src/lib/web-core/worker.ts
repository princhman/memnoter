import { STORAGE_IN_USE, type WebCore, type Reply, type Request } from "./protocol";

// The generated module may be absent on a frontend-only checkout. A literal
// glob lets Vite bundle the bindings and their .wasm asset when present.
const wasm = import.meta.glob<WebCore>("./pkg/memnoter_wasm.js")["./pkg/memnoter_wasm.js"];
const loadFake = import.meta.env.DEV && import.meta.env.VITE_WEB_FAKE_CORE === "1" ? () => import("./fake") : undefined;

function post(reply: Reply, transfer: Transferable[] = []) {
  self.postMessage(reply, { transfer });
}

function postBytes(id: number, value: Uint8Array) {
  const bytes = value.buffer instanceof ArrayBuffer && value.byteLength === value.buffer.byteLength ? value : value.slice();
  post({ kind: "result", id, value: bytes }, [bytes.buffer]);
}

// The core owns one writable database per origin. Hold its lock for the
// worker's lifetime, with a short wait so the prior page can finish a reload.
async function lockStorage(preview: boolean) {
  if (!navigator.locks) throw new Error("Memnoter needs browser storage on HTTPS or localhost.");
  return new Promise<() => void>((resolve, reject) => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException("Memnoter is already open in another tab", STORAGE_IN_USE)), 1500);
    void navigator.locks.request(preview ? "memnoter-web-preview" : "memnoter-web-core", { signal: abort.signal }, () => {
      clearTimeout(timer);
      return new Promise<void>(release => resolve(release));
    }).catch(error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function initialize() {
  const preview = loadFake !== undefined;
  if (!preview && !wasm) throw new Error("The WASM core package is missing. Run scripts/build-web-core.sh to generate it.");
  const release = await lockStorage(preview);
  try {
    const fake = (await loadFake?.())?.createFakeCore();
    const core = fake?.core ?? await wasm!();
    await core.init();
    core.set_event_listener((event, payloadJson) => {
      post({ kind: "event", event, payload: JSON.parse(payloadJson) });
    });
    return { core, preview, flush: fake?.flush };
  } catch (error) {
    release();
    throw error;
  }
}

let initialized: ReturnType<typeof initialize> | undefined;
async function respond(request: Request) {
  const { id } = request;
  try {
    const { core, preview, flush } = await (initialized ??= initialize());
    switch (request.kind) {
      case "init":
        post({ kind: "result", id, value: { preview } });
        break;
      case "call": {
        const value = JSON.parse(core.call(request.command, JSON.stringify(request.args))) as unknown;
        await flush?.();
        post({ kind: "result", id, value });
        break;
      }
      case "binary-call": {
        if (!core.call_binary) throw new Error("Binary commands require the built browser core.");
        const value = JSON.parse(core.call_binary(JSON.stringify(request.args), request.bytes)) as unknown;
        post({ kind: "result", id, value });
        break;
      }
      case "read":
        postBytes(id, core.read_file(request.path));
        break;
      case "write":
        core.write_file(request.path, request.bytes);
        await flush?.();
        post({ kind: "result", id, value: null });
        break;
      case "export-backup":
        if (!core.export_backup) throw new Error("Backup files require the built browser core.");
        // Keep the check and export together so sync cannot change the vault between them.
        if (!request.allowMissing) {
          const missingFiles = JSON.parse(core.call("backup_missing_file_count", "{}")) as number;
          if (missingFiles > 0) {
            post({ kind: "result", id, value: { missingFiles } });
            break;
          }
        }
        postBytes(id, core.export_backup());
        break;
      case "restore-backup":
        if (!core.restore_backup) throw new Error("Backup files require the built browser core.");
        core.restore_backup(new Uint8Array(await request.file.arrayBuffer()));
        post({ kind: "result", id, value: null });
        break;
    }
  } catch (error) {
    const inUse = error instanceof DOMException && error.name === STORAGE_IN_USE;
    post({ kind: "error", id, message: error instanceof Error ? error.message : String(error), code: inUse ? STORAGE_IN_USE : undefined });
  }
}

let queue = Promise.resolve();
self.addEventListener("message", (event: MessageEvent<Request>) => {
  queue = queue.then(() => respond(event.data));
});
