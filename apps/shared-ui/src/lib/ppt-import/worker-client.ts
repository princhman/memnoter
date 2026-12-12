import type { PptConversionReply } from "./index";
export function convertInWorker(bytes: Uint8Array): Promise<{ bytes: Uint8Array; warnings: string[] }> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new Worker(new URL("./convert.worker.ts", import.meta.url), { type: "module" }); }
    catch { reject(new Error("PowerPoint conversion could not start. Try reopening the file.")); return; }
    const finish = () => { clearTimeout(timer); worker.terminate(); };
    const timer = setTimeout(() => { finish(); reject(new Error("This presentation took too long to convert. Save it as .pptx in PowerPoint or LibreOffice.")); }, 30_000);
    worker.onmessage = ({ data }: MessageEvent<PptConversionReply>) => { finish(); if (data.kind === "converted") resolve(data); else reject(new Error(data.message)); };
    worker.onerror = worker.onmessageerror = () => { finish(); reject(new Error("This presentation could not be converted. Save it as .pptx in PowerPoint or LibreOffice.")); };
    try { const copy = new Uint8Array(bytes); worker.postMessage(copy, [copy.buffer]); }
    catch { finish(); reject(new Error("This presentation could not be sent for conversion.")); }
  });
}
