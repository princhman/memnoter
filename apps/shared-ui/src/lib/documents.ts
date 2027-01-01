import { fromBase64 } from "./base64";
import { documentKinds, documentDownloadName, type DocumentKind } from "./document-kinds";
import { invoke } from "@tauri-apps/api/core";
import { call, isNativeHost, isTauri } from "./backend";
import { IS_MAC, IS_WINDOWS } from "./platform";

export interface DocumentRecord {
  id: string;
  moduleId: string | null;
  moduleName: string | null;
  name: string;
  size: number;
  pageCount: number | null;
  createdAt: number;
  available: boolean;
  kind: DocumentKind;
  contentId: string;
  /** A recording held back until a deletion made elsewhere is out of its audio. */
  updating?: boolean;
}

type CoreDocumentRecord = Omit<DocumentRecord, "moduleId" | "moduleName"> & { moduleId: string; moduleName: string };

function documentRecord(record: CoreDocumentRecord): DocumentRecord {
  return record.moduleId ? record : { ...record, moduleId: null, moduleName: null };
}

export const addDocument = (args: { moduleId: string | null; path: string }) =>
  call<CoreDocumentRecord>("add_document", args).then(documentRecord);
export const addDocumentBytes = (args: { moduleId: string | null; name: string; bytes: number[] }) =>
  call<CoreDocumentRecord>("add_document_bytes", args).then(documentRecord);
export const listDocuments = (args: { moduleId?: string } = {}) =>
  call<CoreDocumentRecord[]>("list_documents", args).then(records => records.map(documentRecord));
export const renameDocument = (args: { id: string; name: string }) =>
  call<void>("rename_document", args);
export const setDocumentPageCount = (args: { id: string; pageCount: number }) =>
  call<void>("set_document_page_count", args);
export const deleteDocument = (args: { id: string }) =>
  call<void>("delete_document", args);
export type DocumentUse = {
  moduleName: string;
  reason: "questions" | "history" | "link" | "unreadable";
  questions: string[];
};
/** What keeps a file from being deleted. Empty when nothing does. */
export const documentUses = (id: string) => call<DocumentUse[]>("document_uses", { id });
export const forceDeleteDocument = (args: { id: string }) =>
  call<void>("force_delete_document", args);
export const documentPath = (args: { id: string }) =>
  call<string>("document_path", args);
export async function revealDocument(id: string) {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(await documentPath({ id }));
}
/** Desktop shows the saved file itself; the other platforms keep a download. */
export const canRevealDocument = () => isTauri();
export const revealDocumentLabel = IS_MAC ? "Show in Finder" : IS_WINDOWS ? "Show in File Explorer" : "Show in folder";
/** Saves pending edits, then reveals the file (desktop) or downloads it. */
export async function revealOrDownloadDocument(flush: () => Promise<string>) {
  const id = await flush();
  if (canRevealDocument()) await revealDocument(id);
  else await downloadDocument({ id });
}
export const moveDocument = (args: { id: string; targetId: string; after: boolean }) =>
  call<void>("move_document", args);

export interface DocumentContent { contentId: string; base64: string }
export const STALE_DOCUMENT_CONTENT = "STALE_DOCUMENT_CONTENT";
export const readDocumentContent = (args: { id: string }) =>
  call<DocumentContent>("read_document_content", args);
export const saveDocumentContent = (args: { id: string; bytesBase64: string; expectedContentId: string }) =>
  call<DocumentRecord>("save_document_content", args);
export const publishDocument = (args: { id: string; expectedContentId?: string }) =>
  call<DocumentRecord>("publish_document", args);
export const publishDirtyDocuments = () => call<void>("publish_dirty_documents");
export type PickedDocument = { kind: "document"; document: DocumentRecord } | { kind: "legacy_doc" | "legacy_ppt"; name: string; base64: string };
export const pickDocuments = (args: { moduleId: string | null }) =>
  call<({ Ok: PickedDocument } | { Err: string })[]>("pick_documents", args);


export const resolveDocumentConflict = (args: { id: string; bytesBase64: string; expectedContentId: string }) =>
  call<DocumentRecord>("resolve_document_conflict", args);

export async function downloadDocument({ id }: { id: string }) {
  if (isTauri()) { await invoke("save_document_as", { id }); return; }
  const records = await listDocuments();
  const record = records.find(record => record.id === id);
  if (!record) throw new Error("Document not found");
  const content = await readDocumentContent({ id });
  const bytes = fromBase64(content.base64);
  const url = URL.createObjectURL(new Blob([bytes], { type: documentKinds[record.kind].mime }));
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = record.kind === "latex" ? record.name.replace(/\.(tex|zip)$/i, "") + ".zip" : documentDownloadName(record.name, record.kind);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export interface PrintLayout { width: number; height: number; pages: number; rotated?: number[] }
export interface PrintSheet { rotate: boolean; scale: number }

// The iOS host paginates the print copy at one sheet size, the first page's.
// Pages of the other orientation turn a quarter turn counterclockwise (the
// host turns their PDF page back); any page still too big shrinks to fit.
export function printSheets(pages: { width: number; height: number }[]) {
  const [first = { width: 816, height: 1056 }] = pages;
  const { width, height } = first;
  const sheets = pages.map((page): PrintSheet => {
    const rotate = page.width !== page.height && width !== height && (page.width > page.height) !== (width > height);
    const [across, down] = rotate ? [page.height, page.width] : [page.width, page.height];
    const scale = Math.min(1, width / across, height / down);
    return { rotate, scale };
  });
  return { width, height, sheets };
}

// The layout tells the iOS host the sheet size in CSS pixels and how many
// sheets to print; other platforms read it from the page's @page rules.
export async function printDocument(layout?: PrintLayout) {
  if (isTauri()) await invoke("print_document");
  else if (isNativeHost()) {
    await call<void>("print_editor", layout ?? {});
    window.dispatchEvent(new Event("afterprint"));
  } else window.print();
}
