import { wrappedIndent } from "./wrapped-indent";
import { environmentMatching } from "./environment-matching";
import { memo, useLayoutEffect, useRef } from "react";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { search, searchKeymap } from "@codemirror/search";
import { lintGutter } from "@codemirror/lint";
import type { LatexProject } from "@/lib/latex/project";
import { latexLanguage, latexCompletions } from "./language";
export function wrap(view: EditorView, command: string) {
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const prefix = `\\${command}{`;
  view.dispatch({ changes: { from, to, insert: prefix + selected + "}" }, selection: { anchor: from + prefix.length, head: from + prefix.length + selected.length }, userEvent: "input" });
  view.focus(); return true;
}
export const SourceEditor = memo(function SourceEditor({ project, path, onChange, onView, openFind }: { project: LatexProject; path: string; onChange: () => void; onView: (view: EditorView | null) => void; openFind: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const states = useRef(new Map<string, EditorState>());
  useLayoutEffect(() => {
    if (!host.current) return;
    const content = project.read(path);
    if (typeof content !== "string") return;
    const extensions: Extension[] = [lineNumbers(), highlightActiveLine(), drawSelection(), history(), indentOnInput(), bracketMatching(), closeBrackets(), foldGutter(), lintGutter(), EditorView.lineWrapping, latexLanguage, environmentMatching, wrappedIndent,
      autocompletion({ override: [latexCompletions(project)] }), search({ top: true }),
      EditorView.theme({ "&": { height: "100%", fontSize: "13px", backgroundColor: "var(--background)", color: "var(--foreground)" }, ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "20px", overflow: "auto" }, ".cm-content": { padding: "18px 0 100px" }, ".cm-line": { padding: "0 20px 0 8px" }, ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted-foreground)", border: "none" }, ".cm-gutterElement": { opacity: "0.65" }, ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--accent) 45%, transparent)" }, ".cm-activeLineGutter": { backgroundColor: "transparent" }, ".cm-cursor": { borderLeftColor: "var(--foreground)" }, "&.cm-focused": { outline: "none" }, ".cm-tooltip": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)", border: "none", borderRadius: "8px", boxShadow: "0 4px 20px #0002" }, ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--primary)", color: "var(--primary-foreground)" }, ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)", color: "inherit" }, ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)" }, ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--primary) 30%, transparent)" }, ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "var(--accent)" } }),
      keymap.of([{ key: "Mod-b", run: view => wrap(view, "textbf") }, { key: "Mod-i", run: view => wrap(view, "textit") }, { key: "Mod-/", run: toggleComment }, { key: "Mod-f", run: () => { openFind(); return true; } }, { key: "Mod-h", run: () => { openFind(); return true; } }, { key: "Enter", run: view => {
        const { head, empty } = view.state.selection.main, line = view.state.doc.lineAt(head);
        const begin = /^(\s*)\\begin\{([^}]+)\}\s*$/.exec(line.text);
        if (!empty || !begin || head !== line.to || view.state.sliceDoc(head, head + 100).includes(`\\end{${begin[2]}}`)) return false;
        const indent = begin[1] + "  ";
        view.dispatch({ changes: { from: head, insert: `\n${indent}\n${begin[1]}\\end{${begin[2]}}` }, selection: { anchor: head + 1 + indent.length }, userEvent: "input" }); return true;
      } }, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...searchKeymap, indentWithTab]),
      EditorView.updateListener.of(update => { if (update.docChanged) { project.write(path, update.state.doc.toString()); onChange(); } }),
    ];
    const view = new EditorView({ state: states.current.get(path) ?? EditorState.create({ doc: content, extensions }), parent: host.current });
    onView(view); view.focus();
    return () => { states.current.set(path, view.state); onView(null); view.destroy(); };
  }, [project, path, onChange, onView, openFind]);
  return <div ref={host} className="latex-source h-full min-h-0 min-w-0" />;
});
