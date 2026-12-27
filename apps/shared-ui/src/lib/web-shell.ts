import type { DocumentRecord } from "./documents";
import type { CardExportOptions, CardExportReport } from "./card-export";
import type { AnkiSession } from "./import-anki";
import { readWebFile } from "./web-core/client";
import { appFilePath, type BinaryCommand } from "./web-core/protocol";

type CoreCall = <T>(command: string, args?: object) => Promise<T>;
type WriteFile = (path: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>;
type BinaryCall = <T>(args: BinaryCommand, bytes: Uint8Array[]) => Promise<T>;
let bridge: { call: CoreCall; writeFile?: WriteFile; callBinary?: BinaryCall } | undefined;

export function setWebShellCoreCall(call: CoreCall, writeFile?: WriteFile, callBinary?: BinaryCall) {
  bridge = { call, writeFile, callBinary };
}

export function hasWebShell() {
  return bridge !== undefined;
}

function coreBridge() {
  if (!bridge) throw new Error("Memnoter's browser storage is unavailable.");
  return bridge;
}

const desktopCommands = new Set([
  "set_update_installing", "open_window", "request_desktop_file",
  "primary_window_ready", "confirm_window_close", "cancel_window_exit", "request_restart",
  "confirm_exit", "confirm_restart", "set_editor_history",
]);
const backupCommands = new Set([
  "set_local_backup_enabled", "set_local_backup_layout", "local_backup_image_types",
  "local_backup_markdown_hash", "read_local_backup_edits", "resolve_local_backup_edits", "write_local_backup",
]);
const shellCommands = new Set([
  "pick_pdfs", "pick_documents", "pick_import_folder", "pick_import_image_folder",
  "read_import_images", "close_import_folder", "pick_anki_package", "read_anki_media",
  "close_anki_package", "pick_local_backup_folder", "local_backup_settings",
  "save_document_as", "print_document", "edit_drawing", "drawing_committed",
  "check_spelling", "add_to_dictionary", "spelling_languages", "set_spelling_language", "show_main_settings",
]);

export function isWebShellCommand(command: string): boolean {
  return shellCommands.has(command) || desktopCommands.has(command) || backupCommands.has(command)
    || command.startsWith("plugin:") || command.startsWith("latex_");
}

type PickOptions = { accept?: string; multiple?: boolean; directory?: boolean };
function pickFiles({ accept = "", multiple = false, directory = false }: PickOptions): Promise<File[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.hidden = true;
    if (directory) {
      if (!("webkitdirectory" in input)) {
        reject(new Error("This browser cannot select folders."));
        return;
      }
      input.webkitdirectory = true;
    }
    function finish(files: File[]) {
      input.remove();
      resolve(files);
    }
    input.addEventListener("change", () => finish(Array.from(input.files ?? [])), { once: true });
    input.addEventListener("cancel", () => finish([]), { once: true });
    document.body.append(input);
    try { input.click(); }
    catch (error) { input.remove(); reject(error); }
  });
}

function extension(path: string) {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") + 1 ? path.slice(dot + 1).toLowerCase() : "";
}
const MiB = 1024 * 1024;
// The core reserves 29 bytes for encrypted file framing.
const maxDocumentBytes = 50 * MiB - 29;

function encodeBase64(bytes: Uint8Array) {
  // Each complete chunk ends on a base64 group boundary.
  const chunkSize = 3 * 8192;
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))));
  }
  return parts.join("");
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

async function pickDocuments(moduleId: string | null, pdfsOnly: boolean) {
  // Other kinds belong to a module. Match the desktop picker.
  const shared = pdfsOnly ? ["pdf"] : ["pdf", "md", "markdown"];
  const accepted = pdfsOnly || moduleId === null ? shared : [...shared, "zip", "doc", "ppt", "docx", "pptx", "tex", "memink"];
  const files = await pickFiles({ multiple: true, accept: accepted.map(ext => `.${ext}`).join(",") });
  const results: ({ Ok: unknown } | { Err: string })[] = [];
  for (const file of files) {
    try {
      const ext = extension(file.name);
      if (!accepted.includes(ext)) {
        throw new Error(pdfsOnly ? "Select a PDF document." : moduleId === null ? "Select a PDF or Markdown document." : "Select a supported document.");
      }
      if (ext === "doc" || ext === "ppt") {
        if (file.size > 50 * MiB) throw new Error("This document exceeds the 50 MB limit");
        const base64 = encodeBase64(new Uint8Array(await file.arrayBuffer()));
        results.push({ Ok: { kind: ext === "doc" ? "legacy_doc" : "legacy_ppt", name: file.name, base64 } });
        continue;
      }
      if (file.size > maxDocumentBytes) throw new Error(`This document is ${Math.round(file.size / MiB)} MB. The limit is 50 MB.`);
      const { callBinary } = coreBridge();
      if (!callBinary) throw new Error("Document imports need the browser's file bridge.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const document = await callBinary({ command: "add_document_bytes", moduleId, name: file.name }, [bytes]);
      results.push({ Ok: pdfsOnly ? document : { kind: "document", document } });
    } catch (error) {
      results.push({ Err: errorMessage(error) });
    }
  }
  return results;
}

type DirectoryHandle = FileSystemDirectoryHandle & { values(): AsyncIterableIterator<FileSystemHandle> };
type DirectoryPicker = (options?: { mode: "read" | "readwrite" }) => Promise<DirectoryHandle>;
function directoryPicker() {
  const picker = (window as Window & { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return picker?.bind(window);
}

function exceptionNamed(error: unknown, name: string) {
  return error instanceof DOMException && error.name === name;
}

type FolderFile = { path: string; getFile: () => Promise<File> };
type Folder = { name: string; files: FolderFile[] };
const imageExtensions = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
const importImages = new Map<string, Map<string, FolderFile>>();

async function* directoryFiles(directory: DirectoryHandle, prefix = ""): AsyncGenerator<FolderFile> {
  for await (const handle of directory.values()) {
    if (handle.name.startsWith(".")) continue;
    const path = prefix + handle.name;
    if (handle.kind === "directory") yield* directoryFiles(handle as DirectoryHandle, path + "/");
    else yield { path, getFile: () => (handle as FileSystemFileHandle).getFile() };
  }
}

async function pickFolder(): Promise<Folder | null> {
  const picker = directoryPicker();
  if (picker) {
    let directory: DirectoryHandle | undefined;
    try { directory = await picker({ mode: "read" }); }
    catch (error) {
      if (exceptionNamed(error, "AbortError")) return null;
      if (!exceptionNamed(error, "SecurityError")) throw error;
    }
    if (directory) {
      const files: FolderFile[] = [];
      for await (const file of directoryFiles(directory)) files.push(file);
      return { name: directory.name, files };
    }
  }
  const files = await pickFiles({ directory: true, multiple: true });
  if (!files.length) return null;
  const root = files[0].webkitRelativePath.split("/")[0];
  if (!root) throw new Error("The browser did not return folder paths.");
  return {
    name: root,
    files: files.flatMap(file => {
      const [name, ...parts] = file.webkitRelativePath.split("/");
      if (name !== root || !parts.length || parts.some(part => !part || part.startsWith("."))) return [];
      return [{ path: parts.join("/"), getFile: () => Promise.resolve(file) }];
    }),
  };
}

async function pickImportFolder(imagesOnly: boolean) {
  const folder = await pickFolder();
  if (!folder) return null;
  const sourceId = crypto.randomUUID();
  const images = new Map<string, FolderFile>();
  const entries = [];
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  for (const file of folder.files) {
    const ext = extension(file.path);
    const isImage = imageExtensions.has(ext);
    if (imagesOnly && !isImage) continue;
    if (isImage) images.set(file.path, file);
    const text = ext === "md" ? decoder.decode(await (await file.getFile()).arrayBuffer()) : null;
    entries.push({ path: file.path, text, bytes: null, sourceId });
  }
  if (images.size) importImages.set(sourceId, images);
  return { name: folder.name, entries };
}

async function readImportImages(images: { sourceId: string; path: string }[]) {
  const files = images.map(({ sourceId, path }) => {
    const folder = importImages.get(sourceId);
    if (!folder) throw new Error("Unknown picked folder");
    const file = folder.get(path);
    if (!file) throw new Error("Image is outside the picked folder or unsupported");
    return file;
  });
  const bytes: number[][] = [];
  for (const file of files) {
    bytes.push(Array.from(new Uint8Array(await (await file.getFile()).arrayBuffer())));
  }
  return bytes;
}

async function withImportFile<T>(bytes: Uint8Array<ArrayBuffer>, command: string): Promise<T> {
  const { call, writeFile } = coreBridge();
  if (!writeFile) throw new Error("Anki import needs the browser's file bridge.");
  const path = `imports/web-import-${crypto.randomUUID()}`;
  try {
    await writeFile(path, bytes);
    return await call<T>(command, { path });
  } finally {
    // A failed cleanup must not turn an already committed import into a retry.
    await call("remove_import_file", { path }).catch(error => console.error("Could not remove temporary import file", error));
  }
}

async function pickAnkiPackage() {
  const [file] = await pickFiles({ accept: ".apkg,.colpkg" });
  return file ? openWebAnki(file) : null;
}

export async function openWebAnki(file: File): Promise<AnkiSession> {
  const opened = await withImportFile<AnkiSession>(new Uint8Array(await file.arrayBuffer()), "open_anki_package");
  return { ...opened, fileName: file.name };
}

export function sendWebAnki<T>(command: "stage_anki_media" | "import_anki_module", stagingId: string, body: Uint8Array) {
  const { callBinary } = coreBridge();
  if (!callBinary) throw new Error("Anki import needs the browser's file bridge.");
  return callBinary<T>({ command, stagingId }, [body]);
}

async function readAnkiMedia(sourceId: string, names: string[]) {
  const images = await coreBridge().call<number[][]>("read_anki_media", { sourceId, names });
  if (images.length !== names.length) throw new Error("Unexpected Anki image count.");
  const packed = new Uint8Array(images.reduce((size, bytes) => size + 4 + bytes.length, 0));
  const view = new DataView(packed.buffer);
  let offset = 0;
  for (const bytes of images) {
    view.setUint32(offset, bytes.length, true);
    packed.set(bytes, offset + 4);
    offset += 4 + bytes.length;
  }
  return packed.buffer;
}

let backupDirectory: FileSystemDirectoryHandle | undefined;
const backupSettings = () => ({ folder: backupDirectory?.name ?? null, enabled: false, splitByHeading: false });

async function pickBackupFolder() {
  const picker = directoryPicker();
  if (!picker) throw new Error("This browser cannot grant write access to a backup folder.");
  try { backupDirectory = await picker({ mode: "readwrite" }); }
  catch (error) { if (!exceptionNamed(error, "AbortError")) throw error; }
  return backupSettings();
}

export function downloadWebFile(name: string, file: Blob) {
  const url = URL.createObjectURL(file);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  try { anchor.click(); }
  finally { setTimeout(() => URL.revokeObjectURL(url), 60000); }
}

export async function exportWebCards(options: CardExportOptions, signal: AbortSignal): Promise<CardExportReport | null> {
  const { call } = coreBridge();
  const path = `imports/web-export-${crypto.randomUUID()}`;
  try {
    const report = await call<CardExportReport | null>("export_cards", { path, options });
    if (!report || signal.aborted) return null;
    const bytes = await readWebFile(path);
    downloadWebFile(`Memnoter cards.${options.format === "anki" ? "apkg" : "csv"}`, new Blob([bytes]));
    return report;
  } finally {
    await call("remove_import_file", { path }).catch(error => console.error("Could not remove temporary export file", error));
  }
}

async function saveDocument(id: string) {
  const { call } = coreBridge();
  const records = await call<DocumentRecord[]>("list_documents");
  const record = records.find(row => row.id === id);
  if (!record) throw new Error("Document not found");
  if (!record.available) throw new Error("Document is unavailable");
  const path = await call<string>("document_path", { id });
  const bytes = await readWebFile(appFilePath(path));
  const { documentDownloadName } = await import("./document-kinds");
  let name = record.name;
  if (record.kind !== "latex") name = documentDownloadName(name, record.kind);
  else if (!name.toLowerCase().endsWith(".zip")) name = name.replace(/\.tex$/i, "") + ".zip";
  downloadWebFile(name, new Blob([bytes]));
  return null;
}

type Args = Record<string, unknown>;

function stringArg(args: Args, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new Error(`Expected ${key}.`);
  return value;
}

export async function webShellCall<T>(command: string, args?: object): Promise<T> {
  return await dispatch(command, (args ?? {}) as Args) as T;
}

async function dispatch(command: string, args: Args): Promise<unknown> {
  switch (command) {
    case "pick_pdfs":
    case "pick_documents":
      return pickDocuments(typeof args.moduleId === "string" ? args.moduleId : null, command === "pick_pdfs");
    case "pick_import_folder": return pickImportFolder(false);
    case "pick_import_image_folder": return pickImportFolder(true);
    case "read_import_images": return readImportImages(args.images as Parameters<typeof readImportImages>[0]);
    case "close_import_folder":
      importImages.delete(stringArg(args, "sourceId"));
      return null;
    case "pick_anki_package": return pickAnkiPackage();
    case "read_anki_media": return readAnkiMedia(stringArg(args, "sourceId"), args.names as string[]);
    case "close_anki_package": return coreBridge().call(command, { sourceId: stringArg(args, "sourceId") });
    case "pick_local_backup_folder": return pickBackupFolder();
    case "local_backup_settings": return backupSettings();
    case "save_document_as": return saveDocument(stringArg(args, "id"));
    case "print_document":
      window.print();
      return null;
    case "show_main_settings": {
      const { OPEN_SETTINGS_EVENT, requestApp } = await import("./app-events");
      requestApp(OPEN_SETTINGS_EVENT);
      return null;
    }
    case "edit_drawing":
    case "drawing_committed": {
      const request = {
        moduleId: stringArg(args, "moduleId"),
        imageId: stringArg(args, "imageId"),
        sourceId: typeof args.sourceId === "string" ? args.sourceId : null,
        displayLabel: typeof args.displayLabel === "string" ? args.displayLabel : undefined,
      };
      if (command === "drawing_committed") {
        const { acknowledgeDraft } = await import("./portable-draft");
        await acknowledgeDraft(request, typeof args.draftId === "string" ? args.draftId : null);
        return null;
      }
      const { openPortableDrawing } = await import("../components/portable-drawing");
      return openPortableDrawing(request);
    }
    // The page can enable browser spellcheck, but cannot query or change its dictionary.
    case "check_spelling": return null;
    case "spelling_languages": return { available: [], selected: null };
    case "add_to_dictionary":
    case "set_spelling_language":
      throw new Error("Manage spelling languages and dictionaries in your browser settings.");
    default:
      if (backupCommands.has(command)) throw new Error("Automatic Markdown folder backups are unavailable in the browser.");
      if (command.startsWith("latex_")) throw new Error("LaTeX PDF compilation is unavailable in the browser.");
      if (desktopCommands.has(command) || command.startsWith("plugin:")) throw new Error(`${command} requires the desktop app.`);
      throw new Error(`Unknown web shell command: ${command}`);
  }
}
