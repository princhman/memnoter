import type { CanonicalCommittedBatch } from "@stll/folio-core/canonical/canonicalSession";
import type { DocumentSaveRequest, DocumentSaveResponse } from "./document-save-receiver";

export type WordSaveRequest = DocumentSaveRequest<Pick<CanonicalCommittedBatch, "opId" | "ops" | "version">>;
export type WordSaveResponse = DocumentSaveResponse;
