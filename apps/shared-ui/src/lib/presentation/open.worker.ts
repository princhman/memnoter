import { readZip } from '@pptx-editor.dev/core/store';
import type { OpenRequest, OpenResponse } from './open-protocol';
self.onmessage = (event: MessageEvent<OpenRequest>) => {
  const { id, bytes, limits } = event.data;
  const started = performance.now();
  // The engine's bounds, overlapping-entry checks and OPC validation run before inflation.
  const result = readZip(bytes, limits);
  const buffers = new Set<ArrayBuffer>();
  if (result.ok) for (const entry of result.entries.values()) if (entry.buffer instanceof ArrayBuffer) buffers.add(entry.buffer);
  const response: OpenResponse = { id, result, elapsed: performance.now() - started };
  self.postMessage(response, { transfer: [...buffers] });
};
