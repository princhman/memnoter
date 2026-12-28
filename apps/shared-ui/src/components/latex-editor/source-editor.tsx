import { notePreviewInput } from "@/lib/latex/preview-work";
import { isWebHost } from "@/lib/backend";
import { isWriteAdmitted, watchWriteAdmission } from "@/lib/write-lifecycle";
import { toast } from "sonner";
import { wrappedIndent } from "./wrapped-indent";
import { environmentMatching } from "./environment-matching";
import { memo, useLayoutEffect, useRef } from "react";
import { Compartment, StateEffect, EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { closeBrackets, closeBracketsKeymap, autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { getSearchQuery, searchPanelOpen, SearchQuery, search, searchKeymap, setSearchQuery } from "@codemirror/search";
import { lintGutter } from "@codemirror/lint";
import type { LatexProject } from "@/lib/latex/project";
import { latexLanguage, latexCompletions } from "./language";
// CodeMirror only paints results when its own search panel is mounted.
// Our floating Find bar shares the query and leaves the editor geometry intact.
const matchMark = Decoration.mark({ class: "latex-find-match" });
const currentMark = Decoration.mark({ class: "latex-find-match latex-find-current" });
const findHighlights = EditorView.decorations.of(view => {
  const query = getSearchQuery(view.state);
  if (!query.valid || searchPanelOpen(view.state)) return Decoration.none;
  const selection = view.state.selection.main;
  const marks = [];
  for (const range of view.visibleRanges) {
    const cursor = query.getCursor(view.state, range.from, range.to);
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      const { from, to } = next.value;
      const selected = selection.from === from && selection.to === to;
      if (from < to) marks.push((selected ? currentMark : matchMark).range(from, to));
    }
  }
  return Decoration.set(marks);
});

export function wrap(view: EditorView, command: string) {
  if (view.state.readOnly) return false;
  const { from, to } = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const prefix = `\\${command}{`;
  view.dispatch({ changes: { from, to, insert: prefix + selected + "}" }, selection: { anchor: from + prefix.length, head: from + prefix.length + selected.length }, userEvent: "input" });
  view.focus(); return true;
}
export const SourceEditor = memo(function SourceEditor({ project, path, onChange, onView, states, onSelection, selectPlaceholder, onOpened, readOnly = false }: { readOnly?: boolean; selectPlaceholder?: boolean; onOpened?: () => void; project: LatexProject; path: string; onChange: () => void; onView: (view: EditorView | null) => void; states: Map<string, EditorState>; onSelection: (line: number) => void }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return;
    const content = project.read(path);
    if (typeof content !== "string") return;
    let edited = false;
    const admission = new Compartment();
    const permission = (blocked: boolean) => [EditorState.readOnly.of(blocked || readOnly || !!project.textIssue(path)), EditorView.editable.of(!blocked && !readOnly && !project.textIssue(path))];
    const input = EditorState.transactionFilter.of(transaction => {
      if (!transaction.docChanged) return transaction;
      if (!isWriteAdmitted() || readOnly || project.textIssue(path)) return [];
      let supported = true;
      transaction.changes.iterChanges((_from, _to, _newFrom, _newTo, inserted) => {
        if (!project.canInsertText(path, inserted.toString())) supported = false;
      });
      if (supported) return transaction;
      queueMicrotask(() => toast("This file uses Latin-1. Choose a character supported by Latin-1.", { id: "latex-encoding" }));
      return [];
    });
    const extensions: Extension[] = [EditorState.lineSeparator.of(content.includes("\r\n") ? "\r\n" : "\n"), admission.of(permission(!isWriteAdmitted())), input, lineNumbers(), highlightActiveLine(), drawSelection(), history(), indentOnInput(), bracketMatching(), closeBrackets(), foldGutter(), lintGutter(), EditorView.lineWrapping, latexLanguage, environmentMatching, wrappedIndent,
      autocompletion({ override: [latexCompletions(project)], icons: false, maxRenderedOptions: 100, compareCompletions: (a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }) }), search({ top: true }), findHighlights,
      EditorView.theme({ "&": { height: "100%", fontSize: "13px", backgroundColor: "var(--background)", color: "var(--foreground)" }, ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "20px", overflow: "auto" }, ".cm-content": { padding: "18px 0 100px" }, ".cm-line": { padding: "0 20px 0 8px" }, ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted-foreground)", border: "none" }, ".cm-activeLineGutter": { backgroundColor: "transparent" }, ".cm-cursor": { borderLeftColor: "var(--foreground)" }, "&.cm-focused": { outline: "none" }, ".cm-tooltip": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)", border: "none", borderRadius: "8px", boxShadow: "0 4px 20px #0002" }, ".cm-tooltip-autocomplete ul li[aria-selected]": { backgroundColor: "var(--accent)", color: "var(--accent-foreground)" }, ".cm-matchingBracket": { backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)", color: "inherit" }, ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--primary) 18%, transparent)" }, ".cm-searchMatch-selected": { backgroundColor: "color-mix(in srgb, var(--primary) 30%, transparent)" } }),
      // Match CodeMirror's focused selector so its light default cannot override the app theme.
      EditorView.theme({
        ".cm-foldPlaceholder": { backgroundColor: "var(--muted)", color: "var(--foreground)", border: "none", padding: "0 4px", borderRadius: "4px" },
        ".cm-foldPlaceholder:hover": { backgroundColor: "var(--accent)", color: "var(--accent-foreground)" },
        ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { backgroundColor: "var(--selection)" },
        ".cm-activeLine": { backgroundColor: "color-mix(in srgb, var(--selection) 30%, transparent)" },
        ".cm-scroller:has(.cm-selectionBackground) .cm-activeLine": { backgroundColor: "transparent" },
      }),
      keymap.of([{ key: "Enter", run: view => {
        const { head, empty } = view.state.selection.main, line = view.state.doc.lineAt(head);
        const begin = /^(\s*)\\begin\{([^}]+)\}\s*$/.exec(line.text);
        if (!empty || !begin || head !== line.to || view.state.sliceDoc(head, head + 100).includes(`\\end{${begin[2]}}`)) return false;
        const indent = begin[1] + "  ";
        view.dispatch({ changes: { from: head, insert: `\n${indent}\n${begin[1]}\\end{${begin[2]}}` }, selection: { anchor: head + 1 + indent.length }, userEvent: "input" }); return true;
      } }, ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...searchKeymap, indentWithTab]),
      EditorView.domEventHandlers({ scroll: (_event, view) => {
        view.requestMeasure({ key: onSelection, read: view => view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number, write: line => onSelection(line) });
      } }),
      EditorView.updateListener.of(update => { if (update.selectionSet || update.docChanged) onSelection(update.state.doc.lineAt(update.state.selection.main.head).number); if (update.docChanged) { notePreviewInput(); edited = true; onChange(); } }),
    ];
    if (isWebHost()) extensions.push(EditorView.contentAttributes.of({ spellcheck: "true" }));
    const cached = states.get(path);
    const view = new EditorView({ state: cached?.sliceDoc() === content ? cached.update({effects:StateEffect.reconfigure.of(extensions)}).state : EditorState.create({ doc: content, extensions }), parent: host.current });
    const unwatch = watchWriteAdmission(blocked => view.dispatch({effects:admission.reconfigure(permission(blocked))}));
    const originalText = view.state.sliceDoc();
    const capture = () => { if (!edited) return content; const text = view.state.sliceDoc(); return text === originalText ? content : text; };
    const releaseSource = project.trackText(path, capture);
    if (selectPlaceholder && path === project.mainFile && !cached) {
      const placeholder = "Write your article here.", from = view.state.doc.toString().indexOf(placeholder);
      if (from >= 0) view.dispatch({selection:{anchor:from,head:from+placeholder.length}});
      onOpened?.();
    }
    onView(view); onSelection(view.state.doc.lineAt(view.state.selection.main.head).number); view.focus();
    return () => { unwatch(); releaseSource(); states.set(path, view.state.update({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) }).state); onView(null); view.destroy(); };
  }, [project, path, onChange, onView, states, onSelection, readOnly]);
  // WebKit can replace the fold widget on caret movement before its click.
  return <div ref={host} className="latex-source h-full min-h-0 min-w-0" onMouseDownCapture={event => {
    if (event.button === 0 && event.target instanceof Element && event.target.classList.contains("cm-foldPlaceholder")) {
      event.preventDefault();
      event.stopPropagation();
    }
  }} />;
});
