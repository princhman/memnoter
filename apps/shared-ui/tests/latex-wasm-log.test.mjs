import assert from "node:assert/strict";
import test from "node:test";
import { parseTexLog } from "../src/lib/latex/tex-log.ts";

// Excerpts of logs from the in-browser engine (Siglum 0.2.2, pdfTeX, --file-line-error).
const files = ["main.tex", "chapters/one.tex"];

test("in-browser TeX logs place errors and warnings on the project line that caused them", () => {
  const included = [
    "(/main.tex",
    "LaTeX2e <2025-11-01>",
    "(/texlive/texmf-dist/tex/latex/base/article.cls",
    "Document Class: article 2025/01/22 v1.4n Standard LaTeX document class",
    "(/texlive/texmf-dist/tex/latex/base/size10.clo))",
    "LaTeX Warning: Reference `missing' on page 1 undefined on input line 3.",
    "",
    "(./chapters/one.tex",
    "./chapters/one.tex:2: Undefined control sequence.",
    "l.2 \\badmacro",
    "               here",
    "./chapters/one.tex:2:  ==> Fatal error occurred, no output PDF file produced!",
  ].join("\n");
  assert.deepEqual(parseTexLog(included, "main.tex", files), [
    { severity: "warning", file: "main.tex", line: 3, message: "Reference `missing' on page 1 undefined" },
    { severity: "error", file: "chapters/one.tex", line: 2, message: "Undefined control sequence.", excerpt: "\\badmacro" },
  ]);

  const missingPackage = [
    "(/main.tex",
    "(/texlive/texmf-dist/tex/latex/base/article.cls",
    ")",
    "",
    "! LaTeX Error: File `nonexistentpkg.sty' not found.",
    "",
    "Type X to quit or <RETURN> to proceed,",
    "Enter file name: ",
    "/main.tex:3: Emergency stop.",
    "<read *> ",
    "l.3 \\begin",
    "          {document}^^M",
    "/main.tex:3:  ==> Fatal error occurred, no output PDF file produced!",
  ].join("\n");
  assert.deepEqual(parseTexLog(missingPackage, "main.tex", files), [
    { severity: "error", file: "main.tex", line: 3, message: "File `nonexistentpkg.sty' not found.", excerpt: "\\begin" },
  ]);
});
