import { call } from "./backend";

export interface DocumentRecord {
  id: string;
  moduleId: string;
  moduleName: string;
  name: string;
  size: number;
  pageCount: number | null;
  createdAt: number;
  available: boolean;
  kind: "pdf" | "docx";
  contentId: string;
}

export const addDocument = (args: { moduleId: string; path: string }) =>
  call<DocumentRecord>("add_document", args);
export const addDocumentBytes = (args: { moduleId: string; name: string; bytes: number[] }) =>
  call<DocumentRecord>("add_document_bytes", args);
export const listDocuments = (args: { moduleId?: string } = {}) =>
  call<DocumentRecord[]>("list_documents", args);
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
export const publishDocument = (args: { id: string }) =>
  call<DocumentRecord>("publish_document", args);
export const publishDirtyDocuments = () => call<void>("publish_dirty_documents");
export type PickedDocument = { kind: "document"; document: DocumentRecord } | { kind: "legacy_doc"; name: string; base64: string };
export const pickDocuments = (args: { moduleId: string }) =>
  call<({ Ok: PickedDocument } | { Err: string })[]>("pick_documents", args);
