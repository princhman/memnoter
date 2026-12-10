import type { CanonicalCommittedBatch } from "@stll/folio-core/canonical/canonicalSession";

export type WordSaveRequest =
  | { type: "source"; bytes: Uint8Array }
  | { type: "open"; password?: string }
  | { type: "commit"; batch: Pick<CanonicalCommittedBatch, "opId" | "ops" | "version"> }
  | { type: "save"; id: number; version: number };
export type WordSaveResponse =
  | { type: "saved"; id: number; version: number; bytes: ArrayBuffer }
  | { type: "failed"; message: string };
