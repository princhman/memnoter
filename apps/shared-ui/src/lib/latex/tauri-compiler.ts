import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CompileResult, LatexCompiler, LatexDiagnostic, LatexProject } from "./project";

export interface LatexInstallProgress { phase: "engine" | "support"; bytes: number; total: number }
export interface LatexStatus { installed: boolean; sandboxed: boolean; reason: string | null }
export interface SyncPoint { page: number; rect: [number, number, number, number] }
export interface SourceLocation { file: string; line: number }

type Metadata = { diagnostics: LatexDiagnostic[]; ms: number };
function metadata(value: unknown): Metadata {
  if (typeof value !== "object" || value === null || !("diagnostics" in value) || !Array.isArray(value.diagnostics) || !("ms" in value) || typeof value.ms !== "number") throw new Error("Invalid LaTeX result");
  const diagnostics: LatexDiagnostic[] = [];
  for (const row of value.diagnostics) {
    if (typeof row !== "object" || row === null || !("severity" in row) || !("file" in row) || typeof row.file !== "string" || !("line" in row) || typeof row.line !== "number" || !("message" in row) || typeof row.message !== "string") throw new Error("Invalid LaTeX diagnostic");
    // Overfull/underfull boxes are intentionally hidden by default.
    if (row.severity === "info") continue;
    if (row.severity !== "error" && row.severity !== "warning") throw new Error("Invalid diagnostic severity");
    diagnostics.push({ severity: row.severity, file: row.file, line: row.line, message: row.message });
  }
  return { diagnostics, ms: value.ms };
}
function unpack(value: unknown): CompileResult {
  const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : value instanceof Uint8Array ? value : undefined;
  if (!bytes || bytes.byteLength < 12) throw new Error("Invalid binary LaTeX response");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const jsonLength = view.getUint32(0, true), pdfLength = view.getUint32(4, true), syncLength = view.getUint32(8, true);
  if (12 + jsonLength + pdfLength + syncLength !== bytes.byteLength) throw new Error("Truncated LaTeX response");
  const result = metadata(JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + jsonLength))));
  const pdfStart = 12 + jsonLength, syncStart = pdfStart + pdfLength;
  // IPC owns this packet. Keep views until PDF.js transfers its own working
  // buffer, rather than copying the PDF and SyncTeX payloads during unpacking.
  return { ...result, pdf: pdfLength ? bytes.subarray(pdfStart, syncStart) : undefined, synctex: syncLength ? bytes.subarray(syncStart) : undefined };
}
async function hash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

// One last preview, bounded by its owned IPC packet. Reopening can paint it
// while the backend restores the source-navigation map for the new window.
let lastPreview: { key: string; result: CompileResult } | undefined;
// Each window owns its navigation maps. Reopening a document in that window
// keeps its workspace and preamble without sharing maps with another window.
const documentProjects = new Map<string, string>();
function rememberPreview(key: string, result: CompileResult) {
  let pdf = result.pdf;
  if (!pdf) return result;
  const before = lastPreview?.key === key ? lastPreview.result.pdf : undefined;
  if (before && before.byteLength === pdf.byteLength && before.byteLength <= 1024 * 1024) {
    let identical = true;
    for (let index = 0; index < before.byteLength; index++) if (before[index] !== pdf[index]) { identical = false; break; }
    // An identical native cache response must not restart a warm preview load.
    if (identical) { pdf = before; result = { ...result, pdf }; }
  }
  const retainedBytes = pdf.buffer.byteLength + (result.synctex && result.synctex.buffer !== pdf.buffer ? result.synctex.buffer.byteLength : 0);
  lastPreview = retainedBytes <= 16 * 1024 * 1024 ? { key, result } : undefined;
  return result;
}

/** Desktop compiler; images are raw IPC blobs and unchanged hashes are reused.
 * onPreview delivers the first pass while compile resolves with the final pass.
 * Imported projects are never run when the backend reports no OS sandbox.
 */
export class TauriLatexCompiler implements LatexCompiler {
  private ready = false;
  private hashes = new Map<string, { value: string | Uint8Array; digest: string }>();
  readonly projectId: string;
  constructor(
    private readonly onPreview?: (result: CompileResult) => void,
    private readonly onInstallProgress?: (progress: LatexInstallProgress) => void,
    private readonly onPackageProgress?: (progress: LatexInstallProgress | null) => void,
    documentId?: string,
  ) {
    this.projectId = documentId ? documentProjects.get(documentId) ?? crypto.randomUUID() : crypto.randomUUID();
    if (documentId) {
      documentProjects.delete(documentId);
      documentProjects.set(documentId, this.projectId);
      if (documentProjects.size > 128) documentProjects.delete(documentProjects.keys().next().value!);
    }
  }
  async install(requestId = crypto.randomUUID()): Promise<void> {
    const unlisten = await listen<LatexInstallProgress & { requestId: string }>("latex-install-progress", event => {
      if (event.payload.requestId === requestId) this.onInstallProgress?.(event.payload);
    });
    try { await invoke("latex_install", { requestId }); } finally { unlisten(); }
  }
  status(): Promise<LatexStatus> { return invoke("latex_status"); }
  async compile(project: LatexProject, signal: AbortSignal): Promise<CompileResult> {
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    const cancel = () => { void invoke("latex_cancel", { requestId }).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (!this.ready) {
        let status = await this.status();
        signal.throwIfAborted();
        if (!status.installed) {
          await this.install(requestId);
          signal.throwIfAborted();
          status = await this.status();
        }
        if (!status.sandboxed) throw new Error(status.reason ?? "A working OS sandbox is required");
        this.ready = true;
      }
      const files: Record<string, string> = {};
      const blobs = new Map<string, Uint8Array>();
      for (const [name, value] of project.files) {
        signal.throwIfAborted();
        const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
        const cached = this.hashes.get(name);
        const digest = cached?.value === value ? cached.digest : await hash(bytes);
        this.hashes.set(name, { value, digest });
        blobs.set(digest, bytes);
        files[name] = digest;
      }
      for (const name of this.hashes.keys()) if (!project.files.has(name)) this.hashes.delete(name);
      signal.throwIfAborted();
      const cacheKey = JSON.stringify([project.mainFile, Object.entries(files).sort(([a], [b]) => a.localeCompare(b))]);
      if (lastPreview?.key === cacheKey) this.onPreview?.(lastPreview.result);
      const missing = await invoke<string[]>("latex_missing_blobs", { hashes: [...blobs.keys()] });
      for (const digest of missing) {
        signal.throwIfAborted();
        const bytes = blobs.get(digest);
        if (!bytes) throw new Error("Backend requested an unknown project blob");
        await invoke("latex_put_blob", bytes, { headers: { "x-latex-hash": digest } });
      }
      signal.throwIfAborted();
      const onPreview = new Channel<unknown>();
      onPreview.onmessage = value => { if (!signal.aborted) { const result = rememberPreview(cacheKey, unpack(value)); this.onPreview?.(result); } };
      const unlisten = await listen<LatexInstallProgress & { requestId: string }>("latex-install-progress", event => {
        if (!signal.aborted && event.payload.requestId === requestId) this.onPackageProgress?.(event.payload);
      });
      let bytes: unknown;
      try {
        signal.throwIfAborted();
        bytes = await invoke<unknown>("latex_compile", { requestId, project: { id: this.projectId, mainFile: project.mainFile, files }, onPreview });
      } finally { unlisten(); this.onPackageProgress?.(null); }
      signal.throwIfAborted();
      return rememberPreview(cacheKey, unpack(bytes));
    } finally { signal.removeEventListener("abort", cancel); }
  }
  forward(file: string, line: number): Promise<SyncPoint | null> { return invoke("latex_sync_forward", { id: this.projectId, file, line }); }
  inverse(page: number, x: number, y: number): Promise<SourceLocation | null> { return invoke("latex_sync_inverse", { id: this.projectId, page, x, y }); }
}
