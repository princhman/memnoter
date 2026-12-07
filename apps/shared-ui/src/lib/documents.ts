import { call } from "./backend";

export interface DocumentRecord {
  id: string;
  moduleId: string | null;
  moduleName: string | null;
  name: string;
  size: number;
  pageCount: number | null;
  createdAt: number;
  available: boolean;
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
export const documentPath = (args: { id: string }) =>
  call<string>("document_path", args);
export const moveDocument = (args: { id: string; targetId: string; after: boolean }) =>
  call<void>("move_document", args);
