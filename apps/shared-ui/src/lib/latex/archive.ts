import JSZip from "jszip";
import { memoryProject, type LatexProject } from "./project";
// JSZip exposes this bounded streaming API but omits it from JSZipObject typings.
declare module "jszip" { interface JSZipObject { internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>; } }
// Only locally serialized archives enter this cache. A fresh project owns its
// live source readers; immutable file revisions can be shared with the save.
const packedProjects = new WeakMap<ArrayBuffer, { files: ReadonlyMap<string, string | Uint8Array>; main: string }>();
export function rememberProjectArchive(bytes: ArrayBuffer, files: ReadonlyMap<string, string | Uint8Array>, main: string) {
  if (bytes.byteLength <= 1024 * 1024) packedProjects.set(bytes, { files, main });
}
export const markerName = "memnoter-latex.json";
const limit = 100_000_000 - 29;
export function validPath(path: string) {
  return !!path && !/[\\:\x00-\x1f]/.test(path) && !path.startsWith("/") && path.split("/").every(part => !!part && part !== "." && part !== "..");
}
export function junk(path: string) { return path.split("/").some(part => ["__MACOSX", ".DS_Store", ".git"].includes(part)) || /\.(aux|log|out|toc|fls|fdb_latexmk|synctex(\.gz)?)$/i.test(path); }
export function validateProject(project: LatexProject, maximum = limit) {
  if (project.files.size > 500) throw new Error("LaTeX projects allow at most 500 files");
  const names = new Set<string>(); let total = 0;
  for (const [path, value] of project.files) {
    if (!validPath(path) || path.toLowerCase() === markerName || names.has(path.toLowerCase())) throw new Error(`Invalid or duplicate project path: ${path}`);
    names.add(path.toLowerCase()); total += typeof value === "string" ? new TextEncoder().encode(value).byteLength : value.byteLength;
  }
  if (total > maximum) throw new Error("LaTeX project exceeds 100 MB");
  if (!project.mainFile.toLowerCase().endsWith(".tex") || !project.files.has(project.mainFile)) throw new Error("Choose an existing .tex main file");
}
type OriginalProject = { bytes: ArrayBuffer | Uint8Array; files: ReadonlyMap<string, string | Uint8Array>; main: string };
function unchanged(project: LatexProject, original: OriginalProject) {
  if (project.mainFile !== original.main || project.files.size !== original.files.size) return false;
  for (const [path, value] of project.files) {
    const before = original.files.get(path);
    if (before === undefined) return false;
    if (before === value) continue;
    const left = typeof value === "string" ? new TextEncoder().encode(value) : value;
    const right = typeof before === "string" ? new TextEncoder().encode(before) : before;
    if (left.byteLength !== right.byteLength) return false;
    for (let i = 0; i < left.byteLength; i++) if (left[i] !== right[i]) return false;
  }
  return true;
}
export async function packProject(project: LatexProject, options: { original?: OriginalProject; draft?: boolean } = {}): Promise<ArrayBuffer> {
  // Capture a refused draft before storage policy is applied, so it can be corrected.
  validateProject(project, options.draft ? Infinity : limit);
  const original = options.original;
  // Imported ZIP metadata is not an edit. Return a copy because worker replies transfer it.
  if (original && unchanged(project, original)) return original.bytes instanceof Uint8Array ? original.bytes.slice().buffer : original.bytes.slice(0);
  const archive = new JSZip();
  const files = new Map(project.files); files.set(markerName, JSON.stringify({ version: 1, main: project.mainFile }));
  for (const name of [...files.keys()].sort()) archive.file(name, files.get(name) ?? "", { date: new Date("1980-01-01T00:00:00Z"), createFolders: false, compression: "STORE" });
  const bytes = await archive.generateAsync({ type: "arraybuffer", compression: "STORE", platform: "DOS" });
  if (!options.draft && bytes.byteLength > limit) throw new Error("LaTeX project exceeds 100 MB");
  return bytes;
}
export async function unpackProject(bytes: ArrayBuffer | Uint8Array, importing = false, options: { draft?: boolean } = {}): Promise<LatexProject> {
  // Internal drafts are STORED ZIPs. Their existing byte length bounds unpacking.
  const maximum = options.draft ? Math.max(limit, bytes.byteLength) : limit;
  if (bytes.byteLength > maximum) throw new Error("LaTeX project exceeds 100 MB");
  if (!importing) {
    const buffer = bytes instanceof Uint8Array ? bytes.buffer : bytes;
    const wholeBuffer = !(bytes instanceof Uint8Array) || bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength;
    const cached = wholeBuffer && buffer instanceof ArrayBuffer ? packedProjects.get(buffer) : undefined;
    if (cached) return memoryProject(cached.files, cached.main);
  }
  validateZipDirectory(bytes, maximum);
  const archive = await JSZip.loadAsync(bytes);
  if (Object.keys(archive.files).length > 1000) throw new Error("Too many project entries");
  const files = new Map<string, string | Uint8Array>(); let total = 0; const names = new Set<string>();
  for (const entry of Object.values(archive.files)) {
    const name = entry.name;
    if (entry.dir) continue;
    if (!validPath(entry.unsafeOriginalName ?? name) || !validPath(name) || names.has(name.toLowerCase()) || (typeof entry.unixPermissions === "number" && (entry.unixPermissions & 0o170000) === 0o120000)) throw new Error(`Invalid project path: ${name}`);
    names.add(name.toLowerCase());
    if (importing && junk(name)) continue;
    const data = await boundedEntry(entry, maximum - total); total += data.byteLength;
    if (total > maximum) throw new Error("Unpacked LaTeX project exceeds 100 MB");
    files.set(name, data);
  }
  const marker = files.get(markerName); files.delete(markerName);
  let main: string;
  if (marker !== undefined) {
    const parsed: unknown = JSON.parse(typeof marker === "string" ? marker : new TextDecoder("utf-8", {fatal:true}).decode(marker));
    if (!parsed || typeof parsed !== "object" || !("version" in parsed) || parsed.version !== 1 || !("main" in parsed) || typeof parsed.main !== "string") throw new Error("Invalid LaTeX project marker");
    main = parsed.main;
  } else if (importing) main = chooseMain(files);
  else throw new Error("Missing LaTeX project marker");
  const project = memoryProject(files, main); validateProject(project, maximum); return project;
}
export function chooseMain(files: ReadonlyMap<string, string | Uint8Array>) {
  const tex = [...files.keys()].filter(path => /\.tex$/i.test(path));
  if (!tex.length) throw new Error("This project contains no .tex files");
  const roots = tex.filter(path => { const value = files.get(path); return /\\documentclass\b/.test(typeof value === "string" ? value : new TextDecoder("latin1").decode(value)); });
  return (roots.length ? roots : tex).sort((a, b) => Number(b === "main.tex") - Number(a === "main.tex") || a.split("/").length - b.split("/").length || a.localeCompare(b, undefined, { numeric: true }))[0];
}
export async function importProject(files: File[]) {
  if (files.reduce((total, file) => total + file.size, 0) > limit) throw new Error("LaTeX project exceeds 100 MB");
  if (files.length === 1 && /\.zip$/i.test(files[0].name)) return unpackProject(await files[0].arrayBuffer(), true);
  const entries = new Map<string, string | Uint8Array>();
  for (const file of files) {
    const path = file.webkitRelativePath || file.name;
    if (junk(path)) continue;
    if (entries.has(path)) throw new Error(`Duplicate project path: ${path}`);
    entries.set(path, new Uint8Array(await file.arrayBuffer()));
  }
  const project = memoryProject(entries, chooseMain(entries)); validateProject(project); return project;
}
export function blankProject() { return memoryProject([["main.tex", String.raw`\documentclass{article}
\usepackage{graphicx}
\title{Untitled article}
\author{Author}
\begin{document}
\maketitle
\section{Introduction}
Write your article here.
\begin{equation}
E = mc^2
\end{equation}

\end{document}
`]]); }

// Inspect names before JSZip normalises paths or collapses duplicate entries.
function validateZipDirectory(source: ArrayBuffer | Uint8Array, maximum: number) {
  const bytes = source instanceof Uint8Array ? source : new Uint8Array(source);
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65557) && data.getUint32(end, true) !== 0x06054b50) end--;
  if (end < Math.max(0, bytes.length - 65557)) throw new Error("Invalid project ZIP");
  if (data.getUint16(end + 4, true) || data.getUint16(end + 6, true)) throw new Error("Split project ZIPs are unsupported");
  const count = data.getUint16(end + 10, true); let offset = data.getUint32(end + 16, true), total = 0;
  if (count > 1000) throw new Error("Too many project entries");
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || data.getUint32(offset, true) !== 0x02014b50) throw new Error("Invalid project directory");
    total += data.getUint32(offset + 24, true);
    if (total > maximum) throw new Error("Unpacked LaTeX project exceeds 100 MB");
    const length = data.getUint16(offset + 28, true);
    const name = new TextDecoder("utf-8", {fatal:true}).decode(bytes.subarray(offset + 46, offset + 46 + length)).replace(/\/$/, "");
    if (!validPath(name) || names.has(name.toLowerCase())) throw new Error("Invalid or duplicate project path");
    if (((data.getUint32(offset + 38, true) >>> 16) & 0o170000) === 0o120000) throw new Error("Symlinks are not allowed");
    names.add(name.toLowerCase());
    offset += 46 + length + data.getUint16(offset + 30, true) + data.getUint16(offset + 32, true);
  }
}
function boundedEntry(entry: JSZip.JSZipObject, maximum: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = []; let size = 0;
    const stream = entry.internalStream("uint8array");
    stream.on("data", chunk => { size += chunk.byteLength; if (size > maximum) { stream.pause(); reject(new Error("Unpacked LaTeX project exceeds 100 MB")); } else chunks.push(chunk); });
    stream.on("error", reject);
    stream.on("end", () => { const bytes = new Uint8Array(size); let offset = 0; for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; } resolve(bytes); });
    stream.resume();
  });
}
