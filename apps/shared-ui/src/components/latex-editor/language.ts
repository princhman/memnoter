import { StreamLanguage, HighlightStyle, syntaxHighlighting, foldService } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags } from "@lezer/highlight";
import { snippet, type CompletionContext, type Completion } from "@codemirror/autocomplete";
import { searchLatex } from "@/lib/latex-symbols";
import { projectKeys } from "@/lib/latex/source";
import type { LatexProject } from "@/lib/latex/project";
import { bibKey, projectReferences } from "@/lib/latex/module-references";
import { formatCitation } from "@/lib/reference-adapter";
const environments = ["document", "equation", "align", "figure", "table", "tabular", "itemize", "enumerate", "abstract", "tikzpicture", "theorem", "proof", "verbatim"];
const commands = ["section", "subsection", "subsubsection", "chapter", "textbf", "textit", "emph", "label", "ref", "eqref", "cite", "input", "includegraphics", "caption", "begin", "end", "item", "footnote", "href", "title", "author"];
export function latexCompletions(project: LatexProject) {
  return (context: CompletionContext) => {
    const argument = context.matchBefore(/\\(begin|end|ref|eqref|cite|input|include|includegraphics|label)\{[^}]*$/);
    if (argument) {
      const split = argument.text.indexOf("{");
      const command = argument.text.slice(1, split);
      const values = command === "begin" || command === "end" ? environments : command === "cite" ? projectKeys(project, "cite") : ["ref", "eqref", "label"].includes(command) ? projectKeys(project, "label") : [...project.files.keys()];
      if (command === "cite") {
        // \cite{a,b}: complete the key after the last comma, from the .bib files and the module.
        const comma = argument.text.lastIndexOf(",");
        const from = argument.from + (comma > split ? comma + 1 : split + 1);
        const module = projectReferences(project).map(reference => ({ label: bibKey(reference.citationKey), type: "text", detail: formatCitation([reference.csl]).slice(1, -1) }));
        const options = [...module, ...values.filter(key => !module.some(option => option.label === key)).map(label => ({ label, type: "text", detail: "Citation" }))];
        return { from, options, validFor: /^[\w:./-]*$/ };
      }
      return { from: argument.from + split + 1, options: values.map(label => ({ label, type: "text", detail: command === "begin" || command === "end" ? "Environment" : command === "cite" ? "Citation" : ["ref", "eqref", "label"].includes(command) ? "Label" : "File" })), validFor: /^[\w:./-]*$/ };
    }
    const command = context.matchBefore(/\\[a-zA-Z]*$/);
    if (!command) return null;
    const query = command.text.slice(1);
    const options: Completion[] = commands.map(label => ({ label, type: "keyword", detail: "Command", apply: snippet(`${label}{\${}}`) }));
    if (query) for (const entry of searchLatex(query, { limit: 40 })) {
      if (!options.some(option => option.label === entry.name)) options.push({ label: entry.name, detail: entry.category, type: "function", apply: (view, _completion, from, to) => {
        const insert = entry.insert.replace(/^\\/, "");
        const caret = Math.max(0, entry.caret - (entry.insert.startsWith("\\") ? 1 : 0));
        view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + caret }, userEvent: "input.complete" });
      } });
    }
    return { from: command.from + 1, options, validFor: /^[a-zA-Z]*$/ };
  };
}
export const latexLanguage = [StreamLanguage.define(stex), syntaxHighlighting(HighlightStyle.define([
  { tag: tags.keyword, color: "var(--code-keyword)" }, { tag: [tags.tagName, tags.variableName, tags.propertyName], color: "var(--code-name)" },
  { tag: [tags.string, tags.atom], color: "var(--code-literal)" }, { tag: tags.number, color: "var(--code-number)" },
  { tag: tags.comment, color: "var(--code-comment)", fontStyle: "italic" },
])), foldService.of((state, from, to) => {
  const line = state.doc.sliceString(from, to);
  const begin = /\\begin\{([^}]+)\}/.exec(line);
  if (begin) {
    let depth = 1;
    for (let n = state.doc.lineAt(to).number + 1; n <= state.doc.lines; n++) {
      const next = state.doc.line(n);
      for (const match of next.text.matchAll(/\\(begin|end)\{([^}]+)\}/g)) if (match[2] === begin[1]) depth += match[1] === "begin" ? 1 : -1;
      if (!depth) return { from: to, to: next.from };
    }
  }
  const heading = /\\(section|subsection|subsubsection)\*?\{/.exec(line);
  if (heading) {
    const level = heading[1].length;
    for (let n = state.doc.lineAt(to).number + 1; n <= state.doc.lines; n++) {
      const next = state.doc.line(n), match = /\\(section|subsection|subsubsection)\*?\{/.exec(next.text);
      if (match && match[1].length <= level) return { from: to, to: next.from - 1 };
    }
    return { from: to, to: state.doc.length };
  }
  return null;
})];
