import { useEffect, useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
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
  useEffect(() => {
    const root = anchor.current?.closest(".presentation-editor");
    const listener = (e: Event) => {
      if (!(e instanceof KeyboardEvent)) return;
      const key = e.key.toLowerCase();
      const replace = (key === "h" && e.ctrlKey && !e.metaKey) || (key === "f" && e.altKey);
      if (!(e.ctrlKey || e.metaKey) || (key !== "f" && !replace) || !root?.contains(document.activeElement)) return;
      e.preventDefault(); e.stopPropagation(); setShowReplace(replace); setOpen(true); requestAnimationFrame(() => search.current?.focus());
    };
    root?.addEventListener("keydown", listener); return () => root?.removeEventListener("keydown", listener);
  }, []);
  if (!open) return <span ref={anchor} hidden />;
  const options = { matchCase, wholeWord };
  const matches = editor.find.matches(term, options);
  const step = (previous = false) => { editor.find[previous ? "previous" : "next"](term, options); refresh(value => value + 1); };
  const close = () => { setOpen(false); editor.focus(); };
  return <><span ref={anchor} hidden /><FindBarView searchInput={search} replaceInput={replace} searchTerm={term} setSearchTerm={value => { setTerm(value); editor.find.next(value, options); }} replaceTerm={replacement} setReplaceTerm={setReplacement} showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={matchCase} setCaseSensitive={setMatchCase} option={{ kind: "wholeWords", pressed: wholeWord, onToggle: () => setWholeWord(!wholeWord) }} search={{ count: matches.length, current: editor.find.position(term, options) }} hasResults={matches.length > 0} goToPrevious={() => step(true)} goToNext={() => step()} close={close} handleKeyDown={(e, enter) => { if (e.key === "Enter") { e.preventDefault(); enter(); } if (e.key === "Escape") close(); }} replace={() => { editor.find.replace(term, replacement, options); refresh(value => value + 1); }} replaceMatches={all => { if (all) editor.find.replaceAll(term, replacement, options); else editor.find.replace(term, replacement, options); refresh(value => value + 1); }} readOnly={editor.snapshot().mode === "view"} className="absolute right-4 top-3 z-40" /></>;
}
