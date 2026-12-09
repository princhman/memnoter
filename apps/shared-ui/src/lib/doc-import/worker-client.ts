import { DocImportError } from "./errors";
import type { ConversionReply } from "./index";

export function convertInWorker(bytes: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" });
    } catch {
      reject(new DocImportError("too-damaged"));
      return;
    }
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => {
      finish();
      reject(new DocImportError("too-damaged"));
    }, 15_000);
    worker.onmessage = ({ data }: MessageEvent<ConversionReply>) => {
      finish();
      if (data.kind === "converted") resolve(data.bytes);
      else reject(new DocImportError(data.code));
    };
    worker.onerror = worker.onmessageerror = () => {
      finish();
      reject(new DocImportError("too-damaged"));
    };
    try {
      const copy = new Uint8Array(bytes);
      worker.postMessage(copy, [copy.buffer]);
    } catch {
      finish();
      reject(new DocImportError("too-damaged"));
    }
  });
}
