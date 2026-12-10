import type { readZip, ZipLimits } from '@pptx-editor.dev/core/store';
export type ZipResult = ReturnType<typeof readZip>;
export type OpenRequest = { id: number; bytes: Uint8Array<ArrayBuffer>; limits: ZipLimits };
export type OpenResponse = { id: number; result: ZipResult; elapsed: number };
