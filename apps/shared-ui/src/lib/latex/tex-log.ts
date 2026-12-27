import type { LatexDiagnostic } from "./project";

// Diagnostics from a TeX log written with --file-line-error. The desktop
// engine parses its logs natively; this covers the in-browser engine.
const FILE = /\((?:\.\/|\/)?([^\s()]+\.(?:tex|sty|cls|ltx|def|cfg|clo|fd|aux|toc|bbl|out|lof|lot))|\(|\)/g;
const LOCATED = /^(?:\.\/|\/)?([^\s:]+\.(?:tex|sty|cls|ltx|def|cfg|bbl)):(\d+):\s*(.*)$/;
const WARNING = /^(?:LaTeX(?: Font)?|Package \S+|Class \S+) Warning:\s*(.*)$/;
const INPUT_LINE = / on input line (\d+)\.?/;
const CONTEXT = /^l\.(\d+)\s?(.*)$/;
const CONTINUATION = /^\([A-Za-z][A-Za-z0-9_-]*\)\s+(.*)$/;

export function parseTexLog(log: string, main: string, projectFiles: readonly string[]): LatexDiagnostic[] {
  const resolve = (name: string) => {
    const clean = name.replace(/^\.?\//, "");
    return projectFiles.find(file => file === clean) ?? projectFiles.filter(file => clean.endsWith(`/${file}`)).sort((a, b) => b.length - a.length)[0];
  };
  // TeX hard-wraps log lines at max_print_line (79 by default).
  const lines: string[] = [];
  let previous = 0;
  for (const line of log.split(/\r?\n/)) {
    if (previous === 79 && line && lines.length) lines[lines.length - 1] += line; else lines.push(line);
    previous = line.length;
  }
  const result: LatexDiagnostic[] = [];
  const seen = new Set<string>();
  // Open files: a project path, "" for an installed file, undefined for a bare parenthesis.
  const stack: (string | undefined)[] = [];
  // l.N names a line in the file TeX was reading. Adopt it only for an error
  // located in a project file without its own number.
  let pending: { diagnostic: LatexDiagnostic | undefined; adoptLine: boolean } | undefined;
  let warning: LatexDiagnostic | undefined, warningInProject = false;
  // A missing-file error is followed by "Emergency stop" at the line that
  // asked for the file. That location belongs to the earlier error.
  let unplaced: LatexDiagnostic | undefined;
  const stop = (message: string, file: string | undefined, line: number) => {
    if (!/^(?:Emergency stop|==> Fatal error)/.test(message.trim())) return false;
    if (unplaced && file) { unplaced.file = file; unplaced.line = line; pending = { diagnostic: unplaced, adoptLine: !line }; }
    unplaced = undefined;
    return true;
  };
  const reading = () => { for (let index = stack.length - 1; index >= 0; index--) if (stack[index] !== undefined) return stack[index]!; return main; };
  const push = (diagnostic: LatexDiagnostic) => {
    const key = `${diagnostic.severity}\0${diagnostic.file}\0${diagnostic.line}\0${diagnostic.message}`;
    if (seen.has(key)) return undefined;
    seen.add(key); result.push(diagnostic); return diagnostic;
  };
  const settle = () => {
    if (!warning) return;
    const at = INPUT_LINE.exec(warning.message);
    if (at) { if (warningInProject) warning.line = Number(at[1]); warning.message = warning.message.replace(INPUT_LINE, "").trim(); }
    push(warning); warning = undefined;
  };
  for (const line of lines) {
    if (warning && CONTINUATION.test(line)) { warning.message += ` ${CONTINUATION.exec(line)![1]}`; continue; }
    settle();
    const located = LOCATED.exec(line);
    if (located) {
      const file = resolve(located[1]!);
      if (stop(located[3]!, file, Number(located[2]))) continue;
      // An error inside an installed file is reported on the document as a whole.
      unplaced = undefined;
      pending = { diagnostic: push({ severity: "error", file: file ?? main, line: file ? Number(located[2]) : 0, message: located[3]!.replace(/^LaTeX Error:\s*/, "") }), adoptLine: false };
      continue;
    }
    const context = pending && CONTEXT.exec(line);
    if (pending && context) {
      const diagnostic = pending.diagnostic;
      if (diagnostic && pending.adoptLine) diagnostic.line = Number(context[1]);
      if (diagnostic && context[2] && diagnostic.line) diagnostic.excerpt = context[2].trim();
      pending = undefined;
      continue;
    }
    if (line.startsWith("! ")) {
      const file = reading();
      if (stop(line.slice(2), file || undefined, 0)) continue;
      const diagnostic = push({ severity: "error", file: file || main, line: 0, message: line.slice(2).replace(/^LaTeX Error:\s*/, "") });
      unplaced = diagnostic;
      pending = { diagnostic, adoptLine: !!file };
      continue;
    }
    const match = WARNING.exec(line);
    if (match) {
      const file = reading();
      warning = { severity: "warning", file: file || main, line: 0, message: match[1]! }; warningInProject = !!file;
    }
    for (const token of line.matchAll(FILE)) {
      if (token[0] === ")") stack.pop();
      else stack.push(token[1] ? resolve(token[1]) ?? "" : undefined);
    }
  }
  settle();
  return result;
}
