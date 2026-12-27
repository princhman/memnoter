import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { FIND_EVENT } from "@/lib/app-events";
import { action, matchesShortcut } from "@/lib/shortcuts";
import { FindBarView } from "../find-bar-view";

export function PresentationFind({ editor }: { editor: PptxEditorInstance }) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [replacement, setReplacement] = useState("");
  const [showReplace, setShowReplace] = useState(false);
  const [matchCase, setMatchCase] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [, refresh] = useState(0);
  const anchor = useRef<HTMLSpanElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const replace = useRef<HTMLInputElement>(null);
  const readOnly = editor.snapshot().mode === "view";
  useEffect(() => {
    const root = anchor.current?.closest(".presentation-editor");
    function show(replacing: boolean) {
      setShowReplace(replacing);
      setOpen(true);
      requestAnimationFrame(() => {
        const input = replacing && replace.current ? replace.current : search.current;
        input?.focus();
        input?.select();
      });
    }
    const listener = (event: Event) => show(event instanceof CustomEvent && event.detail === true);
    const nativeFind = (event: Event) => {
      if (!search.current?.closest('[role="search"]')?.contains(document.activeElement)) return;
      event.stopImmediatePropagation();
      show(false);
    };
    root?.addEventListener("presentation-find", listener);
    window.addEventListener(FIND_EVENT, nativeFind, true);
    return () => {
      root?.removeEventListener("presentation-find", listener);
      window.removeEventListener(FIND_EVENT, nativeFind, true);
    };
  }, []);
  // A newly enabled filter may invalidate the current hit. Move to a real
  // match instead of reporting 0/N with an unrelated selection on the slide.
  useLayoutEffect(() => {
    if (!open || !term) return;
    const options = { matchCase, wholeWord };
    if (editor.find.position(term, options) < 0 && editor.find.matches(term, options).length) {
      editor.find.next(term, options);
      refresh(value => value + 1);
    }
  }, [open, term, matchCase, wholeWord, editor]);
  if (!open) return <span ref={anchor} hidden />;
  const options = { matchCase, wholeWord };
  const matches = editor.find.matches(term, options);
  const step = (previous = false) => {
    if (!matches.length) return;
    editor.find[previous ? "previous" : "next"](term, options);
    refresh(value => value + 1);
  };
  const replaceMatches = (all = false) => {
    if (!matches.length || editor.snapshot().mode === "view") return;
    if (all) editor.find.replaceAll(term, replacement, options);
    else editor.find.replace(term, replacement, options);
    refresh(value => value + 1);
  };
  const close = () => { setOpen(false); editor.focus(); };
  return <>
    <span ref={anchor} hidden />
    <FindBarView searchInput={search} replaceInput={replace}
      searchTerm={term} setSearchTerm={setTerm} replaceTerm={replacement} setReplaceTerm={setReplacement}
      showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={matchCase} setCaseSensitive={setMatchCase}
      option={{ kind: "wholeWords", pressed: wholeWord, onToggle: () => setWholeWord(!wholeWord) }}
      search={{ count: matches.length, current: editor.find.position(term, options) }} hasResults={matches.length > 0}
      goToPrevious={() => step(true)} goToNext={() => step()} close={close}
      handleKeyDown={(event, enter) => {
        const matchesKey = (id: string) => matchesShortcut(event.nativeEvent, action(id).keys);
        if (event.key === "Enter") enter();
        else if (event.key === "Escape") close();
        else if (matchesKey("find.next") || matchesKey("find.previous")) step(matchesKey("find.previous"));
        else if (matchesKey("find.open") || matchesKey("find.replace")) {
          anchor.current?.closest(".presentation-editor")?.dispatchEvent(new CustomEvent("presentation-find", {
            detail: !readOnly && matchesKey("find.replace"),
          }));
        } else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      replace={() => replaceMatches()} replaceMatches={replaceMatches} readOnly={readOnly} />
  </>;
}
