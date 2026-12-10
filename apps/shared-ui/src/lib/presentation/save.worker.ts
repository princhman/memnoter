import { writeZip } from "@pptx-editor.dev/core/store";
import type { PresentationSaveRequest, PresentationSaveResponse } from "./save-protocol";
self.onmessage = (event: MessageEvent<PresentationSaveRequest>) => {
  const { id, entries } = event.data;
  try {
    const bytes = new Uint8Array(writeZip(new Map(entries)));
    const response: PresentationSaveResponse = { id, ok: true, bytes: bytes.buffer };
    self.postMessage(response, { transfer: [bytes.buffer] });
  } catch (error) {
    const response: PresentationSaveResponse = { id, ok: false, error: error instanceof Error ? error.message : String(error) };
    self.postMessage(response);
  }
};
