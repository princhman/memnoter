import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import type { DocxEditorRef, FindResult } from "@stll/folio-react";
import { replaceFindMatch, replaceFindMatches } from "@stll/folio-core/prosemirror/replaceFindMatches";
import { FindBarView } from "@/components/find-bar-view";

export function useWordFind(editor: RefObject<DocxEditorRef | null>, readOnly: boolean) {
  const [open, setOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [replaceTerm, setReplaceTerm] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWords, setWholeWords] = useState(false);
  const [result, setResult] = useState<FindResult | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  const openBar = useCallback((replace: boolean) => {
    const state = editor.current?.getEditorRef()?.getActiveView()?.state;
    const text = state && !state.selection.empty ? state.doc.textBetween(state.selection.from, state.selection.to) : "";
    if (text && !text.includes("\n") && text.length <= 200) setSearchTerm(text);
    setShowReplace(replace); setOpen(true); setFocusRequest(value => value + 1);
  }, [editor]);
  const openFind = useCallback(() => openBar(false), [openBar]);
  const openReplace = useCallback(() => openBar(true), [openBar]);
  useLayoutEffect(() => {
    if (!open) return;
    const input = showReplace ? replaceInput.current : searchInput.current;
    input?.focus(); input?.select();
  }, [open, focusRequest]);
  useEffect(() => {
    if (!open) return;
    if (!searchTerm) { editor.current?.clearFind(); setResult(null); return; }
    setResult(editor.current?.find(searchTerm, { matchCase: caseSensitive, matchWholeWord: wholeWords }) ?? null);
  }, [editor, open, searchTerm, caseSensitive, wholeWords]);
  const close = useCallback(() => { setOpen(false); editor.current?.clearFind(); editor.current?.focus(); }, [editor]);
  useEffect(() => {
    const handle = (event: globalThis.KeyboardEvent) => {
      const root = editor.current?.getScrollRoot()?.closest('.word-editor');
      if (!root?.contains(event.target instanceof Node ? event.target : null)) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && ["f", "h"].includes(event.key.toLowerCase())) {
        event.preventDefault(); event.stopImmediatePropagation(); openBar(event.key.toLowerCase() === "h");
      } else if (open && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [editor, open, openBar, close]);
  const next = () => { editor.current?.findNext(); setResult(editor.current?.getFindResult() ?? null); };
  const previous = () => { editor.current?.findPrevious(); setResult(editor.current?.getFindResult() ?? null); };
  const replace = (all: boolean) => {
    if (readOnly || !searchTerm) return;
    const instance = editor.current, view = instance?.getEditorRef()?.getActiveView();
    if (!instance || !view) return;
    // Refresh matches against the current document before applying canonical edits.
    const fresh = instance.find(searchTerm, { matchCase: caseSensitive, matchWholeWord: wholeWords });
    if (!fresh) return;
    if (all) replaceFindMatches(view, fresh.matches, replaceTerm);
    else {
      const match = fresh.matches[result?.currentIndex ?? 0];
      if (match) replaceFindMatch(view, match, replaceTerm);
    }
    setResult(instance.find(searchTerm, { matchCase: caseSensitive, matchWholeWord: wholeWords }));
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>, onEnter: () => void) => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "Enter") { event.preventDefault(); onEnter(); }
  };
  return {
    openFind, openReplace, onResult: setResult,
    bar: open ? <FindBarView className="absolute top-[72px] right-4 z-50" searchInput={searchInput} replaceInput={replaceInput} searchTerm={searchTerm} setSearchTerm={setSearchTerm} replaceTerm={replaceTerm} setReplaceTerm={setReplaceTerm} showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={caseSensitive} setCaseSensitive={setCaseSensitive} option={{ kind: "wholeWords", pressed: wholeWords, onToggle: () => setWholeWords(value => !value) }} search={result ? { count: result.totalCount, current: result.currentIndex } : null} hasResults={!!result?.totalCount} goToPrevious={previous} goToNext={next} close={close} handleKeyDown={keyDown} replace={() => replace(false)} replaceMatches={replace} readOnly={readOnly} /> : null,
  };
}
