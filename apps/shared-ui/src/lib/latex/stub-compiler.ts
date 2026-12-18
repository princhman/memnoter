import { fromBase64 } from "../base64";
import type { LatexCompiler } from "./project";
// WebKit can cancel even a data URL fetch when the test reloads the editor.
import pdfUrl from "../../../tests/fixtures/latex/main.pdf?url&inline";
const samplePdf = fromBase64(pdfUrl.slice(pdfUrl.indexOf(",") + 1));
export const sampleCompiler: LatexCompiler = {
  async compile(project, signal) {
    const start = performance.now();
    await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const done = () => { signal.removeEventListener("abort", cancel); resolve(); };
      const timer = setTimeout(done, 650);
      const cancel = () => { clearTimeout(timer); reject(signal.reason); };
      signal.addEventListener("abort", cancel, { once: true });
    });
    const diagnostics = [...project.files.keys()].flatMap(file => { const value = project.read(file); return typeof value !== "string" ? [] : value.split("\n").flatMap((line, index) => line.includes("\\undefinedcommand") ? [{ severity: "error" as const, file, line: index + 1, message: "Undefined control sequence: \\undefinedcommand" }] : []); });
    if (diagnostics.length) return { diagnostics, ms: performance.now() - start };
    signal.throwIfAborted();
    return { pdf: samplePdf.slice(), diagnostics, ms: performance.now() - start };
  },
};
