import type { DocxEditorRef } from "@stll/folio-react";
import type { CanonicalCommittedBatch } from "@stll/folio-core/canonical/canonicalSession";
import type { DocumentSaveRequest, DocumentSaveResponse } from "./document-save-receiver";

type SaveObserver = NonNullable<ReturnType<DocxEditorRef["observeCanonicalSaves"]>>;
export type WordSaveRequest = DocumentSaveRequest<
  Pick<CanonicalCommittedBatch, "opId" | "ops" | "version"> & Pick<SaveObserver, "schema">
>;
export type WordSaveResponse = DocumentSaveResponse;
