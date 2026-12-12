export type DocImportErrorCode = "password-protected" | "pre-word-97" | "not-word" | "too-damaged";

const messages: Record<DocImportErrorCode, string> = {
  "password-protected": "This document is password-protected. Remove its password in Word before importing it.",
  "pre-word-97": "This document uses a Word format older than Word 97. Save it as .docx in Word before importing it.",
  "not-word": "This file is not a Word 97-2003 document.",
  "too-damaged": "This document is too damaged or too large to import safely.",
};

export class DocImportError extends Error {
  constructor(readonly code: DocImportErrorCode) {
    super(messages[code]);
    this.name = "DocImportError";
  }
}

export const MAX_DOC_BYTES = 32 * 1024 * 1024;
export const MAX_DOCX_BYTES = 64 * 1024 * 1024;
