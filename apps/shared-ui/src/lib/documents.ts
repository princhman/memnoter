import { documentKinds, documentDownloadName, type DocumentKind } from "./document-kinds";
import { invoke } from "@tauri-apps/api/core";
import { call, isTauri, isWebHost } from "./backend";
import { hasWebShell } from "./web-shell";
import { webCoreBinaryCall } from "./web-core/client";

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
}

type CoreDocumentRecord = Omit<DocumentRecord, "moduleId" | "moduleName"> & { moduleId: string; moduleName: string };

function documentRecord(record: CoreDocumentRecord): DocumentRecord {
  return record.moduleId ? record : { ...record, moduleId: null, moduleName: null };
}

export const addDocument = (args: { moduleId: string | null; path: string }) =>
  call<CoreDocumentRecord>("add_document", args).then(documentRecord);
export const addDocumentBytes = ({ bytes, ...args }: { moduleId: string | null; name: string; bytes: Uint8Array }) =>
  (isWebHost() ? webCoreBinaryCall<CoreDocumentRecord>({ command: "add_document_bytes", ...args }, [bytes])
    : call<CoreDocumentRecord>("add_document_bytes", { ...args, bytes: Array.from(bytes) })).then(documentRecord);
export const listDocuments = (args: { moduleId?: string } = {}) =>
  call<CoreDocumentRecord[]>("list_documents", args).then(records => records.map(documentRecord));
export const renameDocument = (args: { id: string; name: string }) =>
  call<void>("rename_document", args);
export const setDocumentPageCount = (args: { id: string; pageCount: number }) =>
  call<void>("set_document_page_count", args);
export const deleteDocument = (args: { id: string }) =>
  call<void>("delete_document", args);
export const documentPath = (args: { id: string }) =>
  call<string>("document_path", args);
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
  if (hasWebShell()) { await call("save_document_as", { id }); return; }
  const records = await listDocuments();
  const record = records.find(record => record.id === id);
  if (!record) throw new Error("Document not found");
  const content = await readDocumentContent({ id });
  const bytes = Uint8Array.from(atob(content.base64), char => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: documentKinds[record.kind].mime }));
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = record.kind === "latex" ? record.name.replace(/\.(tex|zip)$/i, "") + ".zip" : documentDownloadName(record.name, record.kind);
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function printDocument() {
  if (isTauri()) await invoke("print_document");
  else if (hasWebShell()) await call("print_document");
  else window.print();
}
