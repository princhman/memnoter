import type { SiglumCompiler } from "@siglum/engine";
import workerUrl from "@siglum/engine/worker?url";
import type { CompileResult, LatexCompiler, LatexProject } from "./project";
import type { LatexInstallProgress } from "./tauri-compiler";
import { parseTexLog } from "./tex-log";
import { SyncTexMap, type SourceLocation, type SourceNavigation, type SyncPoint } from "./synctex";

/** Siglum's TeX Live 2026 runtime (BusyTeX), pinned to engine 0.2.2.
 * Only fixed engine files and TeX Live bundles are downloaded; the document
 * is compiled in this web view and never leaves the device. Executable files
 * are checked against the release manifest before they run.
 */
export const WASM_RUNTIME = {
  base: "https://packages.siglum.org/releases/tl2026-0cc2592f50103429",
  wasm: { path: "wasm/busytex.wasm", size: 32282976, sha256: "76646057f2178846311c3ed121a0028ccf7e647f01a5df2d1d3b1523446d49f1" },
  glue: { path: "wasm/busytex.js", size: 299658, sha256: "036ecf65da27d4ac611d2864d60b3422af17d6093f386c260675e53c52c55636" },
} as const;
// Holds the engine bytes only. They are verified again whenever they are read.
const WASM_CACHE = "memnoter-latex-engine";

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

async function download(file: { path: string; size: number; sha256: string }, onProgress?: (bytes: number, total: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(`${WASM_RUNTIME.base}/${file.path}`, { credentials: "omit" });
  if (!response.ok || !response.body) throw new Error(`LaTeX engine download failed (HTTP ${response.status})`);
  const bytes = new Uint8Array(file.size);
  let offset = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.byteLength > file.size) { void reader.cancel(); throw new Error("The LaTeX engine download is corrupt"); }
    bytes.set(value, offset); offset += value.byteLength;
    onProgress?.(offset, file.size);
  }
  if (offset !== file.size || await sha256(bytes) !== file.sha256) throw new Error("The LaTeX engine download is corrupt");
  return bytes;
}

async function runtimeFile(file: typeof WASM_RUNTIME.wasm | typeof WASM_RUNTIME.glue, progress?: (bytes: number, total: number) => void) {
  const url = `${WASM_RUNTIME.base}/${file.path}`;
  try {
    const response = await (await caches.open(WASM_CACHE)).match(url);
    if (response) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === file.size && await sha256(bytes) === file.sha256) return bytes;
    }
  } catch { /* Cache Storage may be unavailable. */ }
  const fresh = await download(file, progress);
  try { await (await caches.open(WASM_CACHE)).put(url, new Response(fresh)); } catch { /* Storage may be full. */ }
  return fresh;
}

let engine: Promise<SiglumCompiler> | undefined;
const installListeners = new Set<(progress: LatexInstallProgress) => void>();

/** One engine per page: Siglum keeps a single worker and one compile at a time. */
export function prepareWasmEngine(onProgress?: (progress: LatexInstallProgress) => void): Promise<SiglumCompiler> {
  if (onProgress) installListeners.add(onProgress);
  engine ??= (async () => {
    const report = (bytes: number, total: number) => { for (const listener of installListeners) listener({ phase: "engine", bytes, total }); };
    const [module, glue] = await Promise.all([
      runtimeFile(WASM_RUNTIME.wasm, report).then(bytes => WebAssembly.compile(bytes)),
      runtimeFile(WASM_RUNTIME.glue),
    ]);
    const { SiglumCompiler } = await import("@siglum/engine");
    const compiler = new SiglumCompiler({
      workerUrl,
      wasmUrl: `${WASM_RUNTIME.base}/${WASM_RUNTIME.wasm.path}`,
      // The worker runs the verified glue from memory, not from the network.
      jsUrl: URL.createObjectURL(new Blob([glue], { type: "text/javascript" })),
      bundlesUrl: `${WASM_RUNTIME.base}/bundles`,
      // No package proxy: documents use the packages bundled with the runtime.
      enableCtan: false,
      // The editor keeps its own previews. Do not store document PDFs here.
      enableDocCache: false,
    });
    // Siglum would fetch and compile the binary again without verifying it.
    // Engine 0.2.2 is pinned exactly, so its loader can be replaced.
    compiler._loadWasm = async () => { compiler.wasmModule = module; };
    await compiler.init();
    return compiler;
  })();
  engine.catch(() => { engine = undefined; });
  return engine.finally(() => { if (onProgress) installListeners.delete(onProgress); });
}

function text(value: string | Uint8Array) { return typeof value === "string" ? value : new TextDecoder().decode(value); }

/** Compiles on the device with TeX Live in WebAssembly. Runs are serialized:
 * an aborted run settles in the background before the next one starts.
 */
export class WasmLatexCompiler implements LatexCompiler, SourceNavigation {
  private static queue: Promise<unknown> = Promise.resolve();
  // Navigation follows the last PDF this compiler produced. A failed run keeps
  // showing the previous PDF, so it keeps that PDF's map too. Parsed on demand.
  private sync: { text: string; files: string[]; map?: SyncTexMap } | undefined;
  constructor(private readonly documentId: string = crypto.randomUUID()) {}
  private syncMap(): SyncTexMap | null {
    const sync = this.sync;
    if (!sync) return null;
    try { sync.map ??= SyncTexMap.parse(sync.text, sync.files); }
    catch { this.sync = undefined; return null; }
    return sync.map;
  }
  async forward(file: string, line: number): Promise<SyncPoint | null> { return this.syncMap()?.forward(file, line) ?? null; }
  async inverse(page: number, x: number, y: number): Promise<SourceLocation | null> { return this.syncMap()?.inverse(page, x, y) ?? null; }
  async compile(project: LatexProject, signal: AbortSignal): Promise<CompileResult> {
    signal.throwIfAborted();
    const start = performance.now();
    const files = [...project.files];
    const main = files.find(([name]) => name === project.mainFile)?.[1];
    if (main === undefined) return { diagnostics: [{ severity: "error", file: project.mainFile, line: 0, message: `${project.mainFile} is missing` }], ms: 0 };
    const additionalFiles = Object.fromEntries(files.filter(([name]) => name !== project.mainFile));
    const run = WasmLatexCompiler.queue.catch(() => {}).then(async () => {
      signal.throwIfAborted();
      const compiler = await prepareWasmEngine();
      signal.throwIfAborted();
      // Siglum caches auxiliary files independently of useCache. Scope its
      // keys while this project owns the serialized worker, including on abort.
      const key = compiler.runtimeKey;
      compiler.runtimeKey = `${key}_${this.documentId}`;
      try { return await compiler.compile(text(main), { mainFile: project.mainFile, additionalFiles, useCache: false }); }
      finally { compiler.runtimeKey = key; }
    });
    WasmLatexCompiler.queue = run;
    const aborted = new Promise<never>((_, reject) => {
      const cancel = () => reject(signal.reason);
      if (signal.aborted) cancel(); else signal.addEventListener("abort", cancel, { once: true });
      void run.finally(() => signal.removeEventListener("abort", cancel)).catch(() => {});
    });
    const result = await Promise.race([run, aborted]);
    const names = files.map(([name]) => name);
    const diagnostics = parseTexLog(result.log ?? "", project.mainFile, names);
    if (!result.success && !diagnostics.some(diagnostic => diagnostic.severity === "error")) diagnostics.unshift({ severity: "error", file: project.mainFile, line: 0, message: result.error });
    const synctex = result.success && result.syncTexData ? new TextEncoder().encode(result.syncTexData) : undefined;
    if (result.success && result.pdf) this.sync = result.syncTexData ? { text: result.syncTexData, files: names } : undefined;
    return { pdf: result.success ? result.pdf : undefined, synctex, diagnostics, ms: performance.now() - start, finalPass: true };
  }
}
