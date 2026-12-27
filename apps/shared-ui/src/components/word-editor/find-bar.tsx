import { matchesWordShortcut, wordKeys } from "./shortcuts";
import { FIND_EVENT, usesNativeMenuShortcuts } from "@/lib/app-events";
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
    const input = showReplace && replaceInput.current ? replaceInput.current : searchInput.current;
    input?.focus(); input?.select();
  }, [open, focusRequest]);
  useEffect(() => {
    if (!open) return;
    if (!searchTerm) { editor.current?.clearFind(); setResult(null); return; }
    setResult(editor.current?.find(searchTerm, { matchCase: caseSensitive, matchWholeWord: wholeWords }) ?? null);
  }, [editor, open, searchTerm, caseSensitive, wholeWords]);
  const close = useCallback(() => { setOpen(false); editor.current?.clearFind(); editor.current?.focus(); }, [editor]);
  useEffect(() => {
    if (!open) return;
    const nativeFind = (event: Event) => {
      if (document.activeElement !== searchInput.current && document.activeElement !== replaceInput.current) return;
      event.stopImmediatePropagation();
      openFind();
    };
    window.addEventListener(FIND_EVENT, nativeFind, true);
    return () => window.removeEventListener(FIND_EVENT, nativeFind, true);
  }, [open, openFind]);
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
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const keys = event.nativeEvent;
    if (matchesWordShortcut(keys, wordKeys.find) || matchesWordShortcut(keys, wordKeys.replace)) {
      event.stopPropagation();
      if (matchesWordShortcut(keys, wordKeys.find) && usesNativeMenuShortcuts()) return;
      event.preventDefault();
      if (event.repeat) return;
      const replacing = matchesWordShortcut(keys, wordKeys.replace);
      if (!replacing || !readOnly) openBar(replacing);
    } else if (matchesWordShortcut(keys, wordKeys.nextMatch) || matchesWordShortcut(keys, wordKeys.previousMatch)) {
      event.preventDefault(); event.stopPropagation();
      if (matchesWordShortcut(keys, wordKeys.previousMatch)) previous(); else next();
    } else if (event.key === "Escape") { event.preventDefault(); close(); }
    else if (event.key === "Enter") { event.preventDefault(); onEnter(); }
  };
  return {
    openFind, openReplace, onResult: setResult,
    isFindInput: (target: EventTarget) => target === searchInput.current,
    navigation: { hasMatches: open && !!result?.totalCount, next, previous },
    bar: open ? <FindBarView className="absolute top-2 right-4 z-50" searchInput={searchInput} replaceInput={replaceInput} searchTerm={searchTerm} setSearchTerm={setSearchTerm} replaceTerm={replaceTerm} setReplaceTerm={setReplaceTerm} showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={caseSensitive} setCaseSensitive={setCaseSensitive} option={{ kind: "wholeWords", pressed: wholeWords, onToggle: () => setWholeWords(value => !value) }} search={result ? { count: result.totalCount, current: result.currentIndex } : null} hasResults={!!result?.totalCount} goToPrevious={previous} goToNext={next} close={close} handleKeyDown={keyDown} replace={() => replace(false)} replaceMatches={replace} readOnly={readOnly} /> : null,
  };
}
