import { decodeText, textBytes, textPath, type TextFile } from "./text-file";
export interface LatexProject {
  readonly files: ReadonlyMap<string, string | Uint8Array>;
  mainFile: string;
  remove(path: string): void;
  isText(path: string): boolean;
  textIssue(path: string): string | null;
  canInsertText(path: string, text: string): boolean;
  trackText(path: string, read: () => string): () => void;
  read(path: string): string | Uint8Array | undefined;
  write(path: string, content: string | Uint8Array): void;
}
export function memoryProject(files: Iterable<readonly [string, string | Uint8Array]>, mainFile = "main.tex"): LatexProject {
  const data = new Map(files);
  const textFiles = new Map<string, TextFile>();
  for (const [path, value] of data) if (value instanceof Uint8Array && textPath(path)) textFiles.set(path, decodeText(value));
  const sources = new Map<string, () => string>();
  const mounted = new Map<string, () => string>();
  const assertReaders = () => {
    for (const [path, reader] of mounted) if (sources.get(path) !== reader) throw new Error(`The mounted source reader for ${path} is missing`);
  };
  const write = (path: string, content: string | Uint8Array) => {
    if (sources.has(path)) throw new Error(`Cannot replace the live source ${path}`);
    data.set(path, content);
    const file = textFiles.get(path);
    if (typeof content === "string" && file) file.text = content;
    else if (content instanceof Uint8Array && textPath(path)) textFiles.set(path, decodeText(content));
    else textFiles.delete(path);
  };
  const read = (path: string) => sources.get(path)?.() ?? textFiles.get(path)?.text ?? data.get(path);
  const serialized = (path: string) => { const value = read(path), file = textFiles.get(path); return file && typeof value === "string" ? textBytes(file, value) : value; };
  // Names and sizes stay cheap. Text is captured only at save, compile or navigation boundaries.
  const exposed: ReadonlyMap<string, string | Uint8Array> = {
    get size() { return data.size; },
    has: path => data.has(path), get: serialized, keys: () => data.keys(),
    *values() { assertReaders(); for (const path of data.keys()) { const value = serialized(path); if (value !== undefined) yield value; } return undefined; },
    *entries() { assertReaders(); for (const path of data.keys()) { const value = serialized(path); if (value !== undefined) yield [path, value]; } return undefined; },
    [Symbol.iterator]() { return this.entries(); },
    forEach(callback, thisArg) { for (const [path, value] of this) callback.call(thisArg, value, path, this); },
  };
  return {
    files: exposed, mainFile, read, isText: path => textFiles.has(path) || sources.has(path) || typeof data.get(path) === "string",
    textIssue: path => textFiles.get(path)?.issue ?? null,
    canInsertText: (path, text) => {
      if (textFiles.get(path)?.encoding !== "latin1") return true;
      for (const character of text) if (character.charCodeAt(0) > 255) return false;
      return true;
    },
    remove: path => { sources.delete(path); textFiles.delete(path); data.delete(path); },
    trackText: (path, read) => {
      if (mounted.has(path)) throw new Error(`A source editor is already mounted for ${path}`);
      sources.set(path, read); mounted.set(path, read);
      return () => {
        if (mounted.get(path) !== read) return;
        mounted.delete(path);
        if (sources.get(path) !== read) return;
        const content = read(); sources.delete(path);
        if (data.has(path)) write(path, content);
      };
    },
    write,
  };
}
export interface LatexDiagnostic { severity: "error" | "warning"; file: string; line: number; message: string; excerpt?: string }
export interface CompileResult { pdf?: Uint8Array; synctex?: Uint8Array; diagnostics: LatexDiagnostic[]; ms: number; finalPass?: boolean; instant?: boolean; instantDisabled?: boolean }
export interface LatexCompiler { readonly instantPreview?: boolean; compile(project: LatexProject, signal: AbortSignal, onPreview?: (result: CompileResult) => void): Promise<CompileResult> }
export type CompileState = { compiling: boolean; result: CompileResult; downloadablePdf?: Uint8Array };

// Snapshot source at the compile boundary. Queued edits follow a useful result;
// an explicitly superseded engine run can never replace its successor.
export class LatexSession {
  private abort: AbortController | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private revision = 0;
  private pendingSince: number | undefined;
  private queued = false;
  private previewReady = false;
  private lastCompileMs = 1500;
  private lastGoodPdf: Uint8Array | undefined;
  state: CompileState = { compiling: false, result: { diagnostics: [], ms: 0 } };
  readonly project: LatexProject;
  private compiler: LatexCompiler;
  private changed: (state: CompileState) => void;
  constructor(project: LatexProject, compiler: LatexCompiler, changed: (state: CompileState) => void) {
    this.project = project; this.compiler = compiler; this.changed = changed;
  }
  schedule(delay = this.compiler.instantPreview ? 8 : Math.max(25, Math.min(150, this.lastCompileMs / 40))) {
    // The preview may retain the last good PDF. Only export the latest source.
    this.revision++;
    if (this.state.downloadablePdf) this.publish({ ...this.state, downloadablePdf: undefined });
    if (delay === 0) this.abort?.abort();
    clearTimeout(this.timer);
    this.pendingSince ??= Date.now();
    this.timer = setTimeout(() => { void this.run(); }, Math.min(delay, Math.max(0, 2000 - (Date.now() - this.pendingSince))));
  }
  private publish(state: CompileState) { this.state = state; this.changed(state); }
  private async run() {
    // Let the current engine run produce a usable preview. Restarting it on
    // every short pause can starve the preview indefinitely during typing.
    if (this.state.compiling && this.abort && !this.abort.signal.aborted) {
      if (this.compiler.instantPreview && this.previewReady) this.abort.abort();
      else { this.queued = true; return; }
    }
    this.queued = false;
    this.previewReady = false;
    clearTimeout(this.timer);
    this.pendingSince = undefined;
    this.abort?.abort();
    const revision = this.revision;
    const abort = new AbortController(); this.abort = abort;
    this.publish({ ...this.state, compiling: true });
    try {
      const snapshot = memoryProject(this.project.files, this.project.mainFile);
      const result = await this.compiler.compile(snapshot, abort.signal, preview => {
        if (abort.signal.aborted || this.abort !== abort) return;
        const failed = !preview.instant && preview.diagnostics.some(d => d.severity === "error");
        if (preview.finalPass && !preview.instant && !failed && preview.pdf) this.lastGoodPdf = preview.pdf;
        this.publish({ compiling: true, result: { ...preview,
          // finalPass below can describe the retained PDF. Warning settlement
          // belongs to this engine packet, never to that older painted PDF.
          diagnostics: preview.diagnostics.filter(d => d.severity === "error" || (preview.finalPass && !preview.instant)),
          pdf: failed ? this.lastGoodPdf : preview.pdf ?? this.state.result.pdf,
          finalPass: failed ? !!this.lastGoodPdf : preview.pdf ? preview.finalPass : this.state.result.finalPass,
        } });
        // Diagnostics alone do not mean PhiTeX has finished the bad buffer.
        // Wait for its error response before aborting exact settlement, so a
        // queued correction reuses the resident instead of killing it mid-edit.
        this.previewReady ||= preview.instant === true || (!failed && !!preview.pdf);
        if (this.queued && this.previewReady) void this.run();
      });
      if (abort.signal.aborted) return;
      this.lastCompileMs = result.ms;
      const failed = result.diagnostics.some(d => d.severity === "error");
      if (!failed && result.pdf) this.lastGoodPdf = result.pdf;
      const downloadablePdf = revision === this.revision && !failed && !result.instant ? result.pdf : undefined;
      this.publish({ compiling: false, downloadablePdf, result: { ...result, finalPass: true, pdf: failed ? this.lastGoodPdf : result.pdf ?? this.state.result.pdf } });
    } catch (error) {
      if (abort.signal.aborted) return;
      this.publish({ compiling: false, result: { ...this.state.result, pdf: this.lastGoodPdf, finalPass: true, diagnostics: [{ severity: "error", file: this.project.mainFile, line: 0, message: error instanceof Error ? error.message : String(error) }] } });
    } finally {
      if (this.abort === abort && !abort.signal.aborted && this.queued) void this.run();
    }
  }
  dispose() { this.abort?.abort(); clearTimeout(this.timer); }
}
