import { installDocumentSaveWorker } from "./document-save-worker";
import type { WordSaveRequest, WordSaveResponse } from "./word-save-protocol";

// Keep the entry out of the parser's shared chunk graph. WebKit can evaluate
// a module worker entry again when a lazy parser chunk imports it, replacing
// the message handler with one whose mirror has never opened.
const receive = import("./word-save-receiver").then(({ createWordSaveReceiver }) =>
  createWordSaveReceiver((message: WordSaveResponse, transfer: Transferable[] = []) => self.postMessage(message, { transfer })));
installDocumentSaveWorker<WordSaveRequest, WordSaveResponse>(self, receive, error => ({
  type: "failed", message: error instanceof Error ? error.message : String(error),
}));
