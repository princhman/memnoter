import { ConsoleStdout, File, OpenFile, PreopenDirectory, WASI } from "./wasi/index.js";
import { OpfsVolume } from "./opfs-volume.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let initializing;
let wasm;
let volume;
let fatalError;
let eventListener;
let outboxEvent;

function resultBytes() {
    return new Uint8Array(wasm.memory.buffer, wasm.output_ptr(), wasm.output_len());
}

async function open() {
    if (typeof WorkerGlobalScope === "undefined" || !(self instanceof WorkerGlobalScope)) {
        throw new Error("Memnoter web storage must run in a dedicated Worker");
    }
    const storage = await OpfsVolume.open();
    try {
        const wasi = new WASI([], ["TMPDIR=/tmp", "TZ=UTC"], [
            new OpenFile(new File([])),
            ConsoleStdout.lineBuffered(line => console.log(line)),
            ConsoleStdout.lineBuffered(line => console.error(line)),
            storage.preopen(),
            new PreopenDirectory("/tmp", new Map()),
        ], { debug: false });
        const response = await fetch(new URL("./memnoter_wasm_bg.wasm", import.meta.url));
        if (!response.ok) throw new Error(`Could not load Memnoter Wasm (HTTP ${response.status})`);
        const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), {
            wasi_snapshot_preview1: wasi.wasiImport,
        });
        wasi.initialize(instance);
        wasm = instance.exports;
        if (!wasm.open_core()) throw new Error(decoder.decode(resultBytes()));
        storage.commit();

        wasm.outbox_event_name();
        outboxEvent = decoder.decode(resultBytes());
        wasm.release_buffers();
        volume = storage;
    } catch (error) {
        wasm = undefined;
        storage.close();
        throw error;
    }
}

export function init() {
    initializing ??= open().catch(error => {
        initializing = undefined;
        throw error;
    });
    return initializing;
}

export default init;

function execute(operation, prefix, data, extract) {
    if (fatalError) throw fatalError;
    if (!volume) throw new Error("Memnoter is not initialized");

    let output;
    let error;
    let outboxChanged;
    try {
        const prefixBytes = encoder.encode(prefix);
        const pointer = wasm.input_reserve(prefixBytes.length + data.length);
        const input = new Uint8Array(wasm.memory.buffer, pointer, prefixBytes.length + data.length);
        input.set(prefixBytes);
        input.set(data, prefixBytes.length);
        const ok = wasm[operation](prefixBytes.length);
        if (ok) output = extract(resultBytes());
        else error = new Error(decoder.decode(resultBytes()));
        wasm.release_buffers();

        // Some core errors leave cleanup or other valid transactions to commit.
        volume.commit();
        outboxChanged = wasm.take_outbox_event();
    } catch (cause) {
        // An I/O failure or Wasm trap can leave the working state ahead of the
        // persisted state. Stop accepting commands until a fresh Worker opens it.
        fatalError = new Error(`Memnoter storage stopped. Reload to reopen it. ${cause.message}`, { cause });
        volume.close();
        throw fatalError;
    }
    if (outboxChanged && eventListener) {
        try {
            eventListener(outboxEvent, "null");
        } catch (cause) {
            console.error("Memnoter event listener failed", cause);
        }
    }
    if (error) throw error;
    return output;
}

const empty = new Uint8Array();

export function call(command, argsJson) {
    return execute("run_command", command, encoder.encode(argsJson), bytes => decoder.decode(bytes));
}

export function call_binary(commandJson, bytes) {
    return execute("run_binary_command", commandJson, bytes, result => decoder.decode(result));
}

export function set_event_listener(callback) {
    eventListener = callback;
}

export function read_file(relativePath) {
    return execute("read_asset", relativePath, empty, bytes => bytes.slice());
}

export function write_file(relativePath, bytes) {
    execute("write_asset", relativePath, bytes, () => undefined);
}

export function export_backup() {
    return execute("export_backup", "", empty, bytes => bytes.slice());
}

export function restore_backup(bytes) {
    execute("restore_backup", "", bytes, () => undefined);
}
