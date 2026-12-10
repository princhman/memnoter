import type { PackagePart } from "@pptx-editor.dev/core/store";
export type PresentationSaveRequest = { id: number; parts: [string, PackagePart][] };
export type PresentationSaveResponse = { id: number; ok: true; bytes: ArrayBuffer } | { id: number; ok: false; error: string };
