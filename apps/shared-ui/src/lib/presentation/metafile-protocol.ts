export type MetafileRequest = { type: 'convert'; id: number; bytes: Uint8Array; fonts: readonly Uint8Array[] } | { type: 'abort'; id: number };
export type MetafileResponse = { id: number; ok: true; png: Uint8Array<ArrayBuffer> | null | undefined } | { id: number; ok: false; error: string };
