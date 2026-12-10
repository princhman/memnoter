export type PresentationSaveRequest = { id: number; entries: [string, Uint8Array<ArrayBuffer>][] };
export type PresentationSaveResponse = { id: number; ok: true; bytes: ArrayBuffer } | { id: number; ok: false; error: string };
