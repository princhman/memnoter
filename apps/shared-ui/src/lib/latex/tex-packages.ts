/** TeX packages the in-browser engine's bundles do not ship.
 *
 * Missing files resolve through the desktop's pinned TeX Live 2025 frozen
 * repository (`crates/memnoter-latex/manifest.json`, regenerated into
 * `texlive-packages.json` by `scripts/pin-tex-packages.mjs`). Each archive is
 * checked against its pinned size and SHA-512 before it is unpacked, kept in
 * Cache Storage for offline reuse and checked again whenever it is read.
 * Only package names are requested; no document text, file name or path
 * leaves the device, and no package proxy is used.
 */

export type PinnedPackage = [size: number, sha512: string, relocate: 0 | 1, files: string];
export interface PinnedIndex {
  snapshot: string;
  mirrors: string[];
  maxArchiveBytes: number;
  packages: Record<string, PinnedPackage>;
  dependencies: Record<string, string[]>;
}
/** Downloads `<mirror>/archive/<name>.tar.xz`. Bytes are verified by the caller. */
export type ArchiveTransport = (name: string, mirrors: readonly string[], maxBytes: number, signal?: AbortSignal) => Promise<Uint8Array>;
export interface ArchiveStore {
  get(key: string): Promise<Uint8Array | undefined>;
  put(key: string, bytes: Uint8Array): Promise<void>;
}
export interface PackageResult { files: Map<string, Uint8Array>; dependencies: string[] }
export interface TexPackageOptions {
  index: () => Promise<PinnedIndex>;
  transport: ArchiveTransport;
  store?: ArchiveStore;
  unxz?: (bytes: Uint8Array, maxBytes: number) => Promise<Uint8Array>;
  /** True for a file name the engine's own bundles already ship; those copies win. */
  bundledFile?: (fileName: string) => boolean;
  /** True for a TeX Live package name the engine's bundles already cover.
   * Called for each dependency of a fetched package, so the caller can load
   * that bundle up front instead of in another TeX run. */
  bundledPackage?: (name: string) => boolean;
  onLog?: (message: string) => void;
}

const TEXMF = "/texlive/texmf-dist/";
/** Only trees the TeX engines read. Documentation, sources and scripts are dropped. */
const RUNTIME_TREES = new Set(["tex", "fonts", "bibtex", "dvips"]);
const EXTENSIONS = [".sty", ".cls", ".def", ".clo", ".fd", ".cfg", ".tex", ".ldf", ".tfm", ".pfb", ".otf", ".ttf"];
/** All unpacked archives in a compile, including the parts that are dropped. */
const MAX_EXPANDED_BYTES = 128 * 1024 * 1024;
/** One request's dependency closure. Siglum's retry loop still fetches anything else that proves missing. */
const MAX_CLOSURE_BYTES = 48 * 1024 * 1024;

const own = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
function hex(bytes: ArrayBuffer) { return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, "0")).join(""); }
export async function sha512(bytes: Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-512", bytes as Uint8Array<ArrayBuffer>));
}

/** Plain HTTPS download. Used where cross-origin reads are allowed (tests, Node). */
export const directTransport: ArchiveTransport = async (name, mirrors, maxBytes, signal) => {
  let failure: unknown;
  for (const mirror of mirrors) {
    try {
      const response = await fetch(`${mirror}/archive/${encodeURIComponent(name)}.tar.xz`, { signal, redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) { void reader.cancel(); throw new Error("Archive is larger than its pinned size"); }
        chunks.push(value);
      }
      return concat(chunks, total);
    } catch (error) { failure = error; }
  }
  throw failure instanceof Error ? failure : new Error(String(failure));
};

function concat(chunks: Uint8Array[], total: number) {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

type XzStream = new (compressed: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array>;
/** XZ via xz-embedded in WebAssembly, loaded only when an archive is first unpacked. */
export async function unxz(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  // A UMD bundle: depending on the loader it arrives as named exports, as the
  // default export or only as the `xzwasm` global.
  const module: { XzReadableStream?: XzStream; default?: { XzReadableStream?: XzStream } } = await import("xzwasm");
  const Stream = module.XzReadableStream ?? module.default?.XzReadableStream ?? (globalThis as { xzwasm?: { XzReadableStream?: XzStream } }).xzwasm?.XzReadableStream;
  if (!Stream) throw new Error("The XZ decompressor did not load");
  const reader = new Stream(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream()).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { void reader.cancel(); throw new Error("TeX package expands beyond its limit"); }
    // xz-embedded reuses its output buffer between reads.
    chunks.push(value.slice());
  }
  return concat(chunks, total);
}

export interface TarFile { path: string; bytes: Uint8Array }
/** Regular files of a ustar/GNU/pax archive. Links and directories are skipped. */
export function readTar(tar: Uint8Array): TarFile[] {
  const decoder = new TextDecoder();
  const field = (offset: number, length: number) => {
    const bytes = tar.subarray(offset, offset + length);
    const end = bytes.indexOf(0);
    return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end));
  };
  const files: TarFile[] = [];
  let longName: string | undefined;
  let offset = 0;
  while (offset + 512 <= tar.length) {
    if (tar.subarray(offset, offset + 512).every(byte => byte === 0)) break;
    const size = Number.parseInt(field(offset + 124, 12).trim() || "0", 8);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error("Invalid TeX package archive");
    const type = String.fromCharCode(tar[offset + 156] || 48);
    const prefix = field(offset + 257, 6).startsWith("ustar") ? field(offset + 345, 155) : "";
    const headerName = prefix ? `${prefix}/${field(offset, 100)}` : field(offset, 100);
    const start = offset + 512;
    const end = start + size;
    if (end > tar.length) throw new Error("Truncated TeX package archive");
    const body = tar.subarray(start, end);
    offset = start + Math.ceil(size / 512) * 512;
    if (type === "L") { longName = decoder.decode(body).replace(/\0+$/, ""); continue; }
    if (type === "x") {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(decoder.decode(body))?.[1];
      if (path) longName = path;
      continue;
    }
    if (type === "g") continue;
    const path = longName ?? headerName;
    longName = undefined;
    if (type === "5" || type === "1" || type === "2") continue;
    if (type !== "0" && type !== "7") throw new Error(`Unsupported entry in TeX package archive: ${path}`);
    files.push({ path, bytes: body });
  }
  return files;
}

/** Maps an archive member to its place in the engine's tree, or null to drop it. */
export function runtimePath(path: string, relocated: boolean): string | null {
  let parts = path.split("/");
  if (parts[0] === ".") parts = parts.slice(1);
  if (path.startsWith("/") || parts.some(part => !part || part === "." || part === ".." || part.includes("\\") || part.includes("\0"))) {
    throw new Error(`Unsafe path in TeX package archive: ${path}`);
  }
  if (!relocated) {
    if (parts[0] !== "texmf-dist") return null;
    parts = parts.slice(1);
  }
  if (parts.length < 2 || !RUNTIME_TREES.has(parts[0])) return null;
  if (parts[parts.length - 1].endsWith(".fmt")) throw new Error("Prebuilt TeX formats are not allowed");
  return TEXMF + parts.join("/");
}

/** Cache Storage for verified archives, bounded by size. Entries are keyed by their digest. */
export function cacheArchiveStore(cacheName = "memnoter-tex-packages", budgetBytes = 256 * 1024 * 1024): ArchiveStore {
  const url = (key: string) => `https://tex-packages.memnoter.invalid/${key}`;
  return {
    async get(key) {
      try {
        const response = await (await caches.open(cacheName)).match(url(key));
        return response ? new Uint8Array(await response.arrayBuffer()) : undefined;
      } catch { return undefined; }
    },
    async put(key, bytes) {
      try {
        const cache = await caches.open(cacheName);
        await cache.put(url(key), new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "content-length": String(bytes.byteLength), "x-stored": String(Date.now()) } }));
        const entries = await Promise.all((await cache.keys()).map(async request => {
          const response = await cache.match(request);
          return { request, size: Number(response?.headers.get("content-length") ?? 0), stored: Number(response?.headers.get("x-stored") ?? 0) };
        }));
        let total = entries.reduce((sum, entry) => sum + entry.size, 0);
        for (const entry of entries.sort((a, b) => a.stored - b.stored)) {
          if (total <= budgetBytes) break;
          if (entry.request.url === url(key)) continue;
          await cache.delete(entry.request);
          total -= entry.size;
        }
      } catch { /* Storage may be unavailable or full; the archive is still used for this session. */ }
    },
  };
}

/** Drop-in replacement for Siglum's CTANFetcher that only uses pinned, verified archives. */
export class TexPackageFetcher {
  private readonly fileCache = new Map<string, Uint8Array>();
  private readonly loaded = new Map<string, Map<string, Uint8Array>>();
  private readonly inflight = new Map<string, Promise<Map<string, Uint8Array>>>();
  private fileIndex: Map<string, string> | undefined;
  private failures: string[] = [];
  private expanded = 0;
  private signal?: AbortSignal;

  beginCompile(signal: AbortSignal) {
    this.signal = signal;
    this.failures = [];
    this.clearMountedFiles();
  }
  private readonly options: TexPackageOptions;
  fetchCount = 0;
  constructor(options: TexPackageOptions) { this.options = options; }

  private log(message: string) { this.options.onLog?.(message); }

  private async files(): Promise<{ index: PinnedIndex; files: Map<string, string> }> {
    const index = await this.options.index();
    if (!this.fileIndex) {
      const files = new Map<string, string>();
      for (const [name, [, , , listing]] of Object.entries(index.packages)) {
        for (const group of listing ? listing.split(" ") : []) {
          const colon = group.indexOf(":");
          const extension = group.slice(0, colon);
          for (const stem of group.slice(colon + 1).split(",")) files.set(`${stem}.${extension}`, name);
        }
      }
      this.fileIndex = files;
    }
    return { index, files: this.fileIndex };
  }

  /** Package that ships a file. Bare font names are looked up as metrics and outlines. */
  async lookupPackageForFile(fileName: string): Promise<string | null> {
    const { files } = await this.files();
    const base = fileName.slice(fileName.lastIndexOf("/") + 1);
    return files.get(base) ?? files.get(`${base}.tfm`) ?? files.get(`${base}.pfb`) ?? null;
  }

  private async resolve(name: string): Promise<string | null> {
    const { index } = await this.files();
    if (own(index.packages, name)) return name;
    const direct = await this.lookupPackageForFile(name);
    if (direct) return direct;
    for (const extension of EXTENSIONS) {
      const owner = await this.lookupPackageForFile(name + extension);
      if (owner) return owner;
    }
    return null;
  }

  private async archive(index: PinnedIndex, name: string): Promise<Uint8Array> {
    const [size, digest] = index.packages[name];
    const key = `${name}-${digest.slice(0, 32)}.tar.xz`;
    const cached = await this.options.store?.get(key);
    if (cached && cached.byteLength === size && await sha512(cached) === digest) return cached;
    let failure: unknown;
    for (const mirror of index.mirrors) {
      this.signal?.throwIfAborted();
      try {
        const bytes = await this.options.transport(name, [mirror], Math.min(size, index.maxArchiveBytes), this.signal);
        this.signal?.throwIfAborted();
        if (bytes.byteLength !== size || await sha512(bytes) !== digest) throw new Error(`The download of TeX package ${name} did not match TeX Live`);
        this.fetchCount++;
        await this.options.store?.put(key, bytes);
        return bytes;
      } catch (error) { failure = error; }
    }
    throw failure ?? new Error("No TeX package mirror available");
  }

  private load(index: PinnedIndex, name: string): Promise<Map<string, Uint8Array>> {
    const done = this.loaded.get(name);
    if (done) return Promise.resolve(done);
    let pending = this.inflight.get(name);
    if (!pending) {
      pending = (async () => {
        const [size, , relocate] = index.packages[name];
        if (size > index.maxArchiveBytes) throw new Error(`TeX package ${name} is too large to download on this device`);
        const archive = await this.archive(index, name);
        this.signal?.throwIfAborted();
        const tar = await (this.options.unxz ?? unxz)(archive, MAX_EXPANDED_BYTES - this.expanded);
        this.signal?.throwIfAborted();
        if (this.expanded + tar.byteLength > MAX_EXPANDED_BYTES) throw new Error("TeX package expansion limit exceeded");
        this.expanded += tar.byteLength;
        const files = new Map<string, Uint8Array>();
        for (const entry of readTar(tar)) {
          const path = runtimePath(entry.path, relocate === 1);
          if (!path) continue;
          // The engine's own TeX Live 2026 copy of a file always wins.
          if (this.options.bundledFile?.(path.slice(path.lastIndexOf("/") + 1))) continue;
          const bytes = entry.bytes.slice();
          files.set(path, bytes);
          this.fileCache.set(path, bytes);
        }
        this.loaded.set(name, files);
        this.log(`[TEX] ${name}: ${files.size} files from ${index.snapshot}`);
        return files;
      })().finally(() => this.inflight.delete(name));
      this.inflight.set(name, pending);
    }
    return pending;
  }

  /** The package and, within a size budget, the dependencies the engine's bundles lack. */
  private async closure(index: PinnedIndex, root: string): Promise<string[]> {
    const order: string[] = [];
    const seen = new Set<string>();
    let bytes = 0;
    const visit = (name: string, isRoot: boolean) => {
      if (seen.has(name) || !own(index.packages, name)) return;
      seen.add(name);
      // A bundled package is not downloaded, but what it needs may not be bundled.
      const bundled = !isRoot && this.options.bundledPackage?.(name);
      if (!bundled) {
        if (!isRoot && bytes + index.packages[name][0] > MAX_CLOSURE_BYTES) return;
        bytes += index.packages[name][0];
        order.push(name);
      }
      for (const dependency of index.dependencies[name] ?? []) visit(dependency, false);
    };
    visit(root, true);
    return order;
  }

  /** Siglum calls this with a package name or file stem; older TeX Live years are not offered. */
  async fetchPackage(packageName: string, options: { tlYear?: number | null } = {}): Promise<PackageResult | null> {
    this.signal?.throwIfAborted();
    if (options.tlYear) return null;
    const name = await this.resolve(packageName);
    if (!name) { this.log(`[TEX] ${packageName}: not in TeX Live`); return null; }
    const { index } = await this.files();
    const files = new Map<string, Uint8Array>();
    let found = false;
    for (const member of await this.closure(index, name)) {
      this.signal?.throwIfAborted();
      try {
        for (const [path, bytes] of await this.load(index, member)) files.set(path, bytes);
        if (member === name) found = true;
      } catch (error) {
        this.signal?.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        this.log(`[TEX] ${member}: ${message}`);
        if (member === name) { this.failures.push(`${name}: ${message}`); return null; }
      }
    }
    return found ? { files, dependencies: [] } : null;
  }

  async batchFetchPackages(packageNames: string[]) {
    const fetched: string[] = [], failed: string[] = [], skipped: string[] = [];
    for (const name of new Set(packageNames)) {
      const owner = await this.resolve(name);
      if (owner && this.loaded.has(owner)) { skipped.push(name); continue; }
      (await this.fetchPackage(name) ? fetched : failed).push(name);
    }
    return { fetched, failed, skipped };
  }

  /** Named system fonts are not offered on device. XeLaTeX keeps bundled and file-based fonts. */
  async resolveFontPackages(fontNames: string[]) { return { packages: [] as string[], unresolved: fontNames }; }

  /** Download failures since the last call, for the compile's diagnostics. */
  takeFailures(): string[] { const failures = this.failures; this.failures = []; return failures; }

  getCachedFiles(): Record<string, Uint8Array> { return Object.fromEntries(this.fileCache); }
  getMountedFiles(): string[] { return [...this.fileCache.keys()]; }
  getStats() { return { fetchCount: this.fetchCount, mountedFiles: this.fileCache.size }; }
  clearMountedFiles() { this.expanded = 0; this.fileCache.clear(); this.loaded.clear(); }
}
