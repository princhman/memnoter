import "@/App.css";
import { createRoot } from "react-dom/client";
import { createRootRoute, createRouter, createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";
import { ActiveEditorProvider } from "@/lib/active-editor-context";
import LatexEditor from "@/components/latex-editor";
import { memoryProject, type CompileResult, type LatexCompiler } from "@/lib/latex/project";
import { SyncTexMap, type SourceNavigation } from "@/lib/latex/synctex";
import pdfUrl from "../fixtures/latex/siglum-sync.pdf?url";
import synctex from "../fixtures/latex/siglum-sync.synctex?raw";

// The source of tests/fixtures/latex/siglum-sync.{pdf,synctex}, which the
// in-browser TeX Live engine (Siglum 0.2.2) produced. ?engine=real compiles
// it again with that engine instead, as iPhone and iPad do.
const main = [
  "\\documentclass{article}",
  "\\begin{document}",
  "\\section{Opening}",
  "First paragraph on the first page.",
  "\\newpage",
  "\\input{chapters/two}",
  "\\end{document}",
].join("\n");
const chapter = ["\\section{Second}", "", "Text from the chapter file on page two.", "", "\\[ e^{i\\pi} + 1 = 0 \\]"].join("\n");
const project = memoryProject([["main.tex", main], ["chapters/two.tex", chapter]]);

class FixtureCompiler implements LatexCompiler, SourceNavigation {
  private readonly map = SyncTexMap.parse(synctex, ["main.tex", "chapters/two.tex"]);
  async compile(): Promise<CompileResult> {
    const pdf = new Uint8Array(await (await fetch(pdfUrl)).arrayBuffer());
    return { pdf, synctex: new TextEncoder().encode(synctex), diagnostics: [], ms: 1, finalPass: true };
  }
  async forward(file: string, line: number) { return this.map.forward(file, line); }
  async inverse(page: number, x: number, y: number) { return this.map.inverse(page, x, y); }
}

let compiler: LatexCompiler & SourceNavigation;
if (new URLSearchParams(location.search).get("engine") === "real") {
  const { prepareWasmEngine, WasmLatexCompiler } = await import("@/lib/latex/wasm-compiler");
  await prepareWasmEngine();
  compiler = new WasmLatexCompiler("latex-sync-fixture");
} else compiler = new FixtureCompiler();
Object.assign(window, { latexSync: { compiler, project } });
const route = createRootRoute({ component: () => <ActiveEditorProvider><LatexEditor project={project} compiler={compiler} documentId="latex-sync-fixture" onClose={() => {}} /></ActiveEditorProvider> });
const router = createRouter({ routeTree: route, history: createMemoryHistory({ initialEntries: ["/"] }) });
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
