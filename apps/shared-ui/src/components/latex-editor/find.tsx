import { useEffect, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { EditorView } from "@codemirror/view";
import { SearchQuery, setSearchQuery, findNext, findPrevious, replaceNext, replaceAll, getSearchQuery } from "@codemirror/search";
import { FindBarView } from "@/components/find-bar-view";
import { action, matchesShortcut } from "@/lib/shortcuts";

export type LatexFindHandle = { step: (previous: boolean) => void };

export function LatexFind({ view, close, request, readOnly, ref }: {
  view: RefObject<EditorView | null>;
  close: () => void;
  request: { replace: boolean };
  readOnly: boolean;
  ref: RefObject<LatexFindHandle | null>;
}) {
  const [term, setTerm] = useState(() => { const editor = view.current; return editor ? editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to) : ""; }), [replacement, setReplacement] = useState(""), [showReplace, setShowReplace] = useState(request.replace), [matchCase, setMatchCase] = useState(false), [whole, setWhole] = useState(false), [result, setResult] = useState({ count: 0, current: 0 });
  const input = useRef<HTMLInputElement>(null), replace = useRef<HTMLInputElement>(null);
  function count() {
    const editor = view.current; if (!editor) return;
    const cursor = getSearchQuery(editor.state).getCursor(editor.state.doc); let count = 0, current = 0;
    for (let next = cursor.next(); !next.done; next = cursor.next()) { if (next.value.from < editor.state.selection.main.from) current++; count++; }
    setResult({ count, current: Math.min(current, Math.max(0, count - 1)) });
  }
  useEffect(() => {
    setShowReplace(request.replace);
    input.current?.focus();
    input.current?.select();
  }, [request]);
  useEffect(() => {
    view.current?.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: term, replace: replacement, caseSensitive: matchCase, wholeWord: whole })) }); count();
  }, [view, term, replacement, matchCase, whole]);
  useEffect(() => {
    const editor = view.current; if (!editor || !term) return;
    const cursor = getSearchQuery(editor.state).getCursor(editor.state.doc);
    let nearest: { from: number; to: number } | undefined;
    const caret = editor.state.selection.main.head;
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      if (!nearest || Math.abs(next.value.from - caret) < Math.abs(nearest.from - caret)) nearest = next.value;
    }
    if (nearest) editor.dispatch({ selection: { anchor: nearest.from, head: nearest.to }, effects: EditorView.scrollIntoView(nearest.from) });
    count();
  }, [view, term, matchCase, whole]);
  useEffect(() => {
    const editor = view.current;
    return () => {
      if (editor && editor === view.current) editor.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "" })) });
    };
  }, [view]);
  const run = (command: (view: EditorView) => boolean) => {
    if (!view.current) return;
    command(view.current);
    count();
  };
  const step = (previous: boolean) => { if (term) run(previous ? findPrevious : findNext); };
  const applyReplace = (all = false) => {
    if (!readOnly && term) run(all ? replaceAll : replaceNext);
  };
  useImperativeHandle(ref, () => ({ step }));
  return (
    <div data-latex-find onKeyDownCapture={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      const matches = (id: string) => matchesShortcut(event.nativeEvent, action(id).keys);
      if (matches("find.open")) { input.current?.focus(); input.current?.select(); }
      else if (matches("find.replace")) setShowReplace(value => !value);
      else if (matches("find.next") || matches("find.previous")) step(matches("find.previous"));
      else if (event.key === "Escape") close();
      else return;
      event.preventDefault();
      event.stopPropagation();
    }}>
      <FindBarView className="absolute right-3 top-2 z-30" searchInput={input} replaceInput={replace}
        searchTerm={term} setSearchTerm={setTerm} replaceTerm={replacement} setReplaceTerm={setReplacement}
        showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={matchCase} setCaseSensitive={setMatchCase}
        option={{ kind: "wholeWords", pressed: whole, onToggle: () => setWhole(v => !v) }}
        search={result} hasResults={result.count > 0} goToNext={() => step(false)} goToPrevious={() => step(true)}
        close={close} readOnly={readOnly} handleKeyDown={(event, enter) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key !== "Enter") return;
          event.preventDefault();
          enter();
        }} replace={() => applyReplace()} replaceMatches={applyReplace} />
    </div>
  );
}
