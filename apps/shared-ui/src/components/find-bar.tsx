import { FindBarView } from "./find-bar-view";
import { action, bindsInJS, matchesShortcut } from "@/lib/shortcuts";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useRouter } from "@tanstack/react-router";
import { FindAndReplacePluginKey } from "@tiptap/extension-find-and-replace";
import { useEditorState } from "@tiptap/react";
import { useSelector } from "@tanstack/react-store";
import type { Editor } from "@tiptap/core";
import { useActiveEditor } from "@/lib/active-editor-context";
import { getFoldedRanges, headingFoldKey } from "@/lib/heading-fold";
import { changesHiddenContent, getFocusedSectionRange, sectionContainsRange } from "@/lib/section-focus";
import { scrollCurrentResultIntoView } from "@/lib/find-highlights";
import { clearFindRequest, findInInlineMath, findRequestStore } from "@/lib/find-request";
import { stopScrollRestore } from "@/lib/view-persistence";
import { FIND_EVENT, usesNativeMenuShortcuts } from "@/lib/app-events";

// A match outside the focused section or inside a fold is hidden, so show it first.
function revealCurrentResult(editor: Editor) {
  const { results, currentIndex } = editor.storage.findAndReplace;
  const match = currentIndex == null ? undefined : results[currentIndex];
  if (match) unhide(editor, match);
  scrollCurrentResultIntoView(editor.view);
}

function unhide(editor: Editor, match: { from: number; to: number }) {
  const focused = getFocusedSectionRange(editor.state);
  if (focused && !sectionContainsRange(focused, match)) {
    editor.commands.showDocument();
  }
  // Unfold only what covers the match; other ids stay, even ones kept for undo.
  const covering = new Set(
    getFoldedRanges(editor.state)
      .filter((range) => match.from < range.to && match.to > range.from)
      .map((range) => range.id),
  );
  if (covering.size) {
    const folded = headingFoldKey.getState(editor.state)?.folded ?? [];
    editor.commands.setFolds(folded.filter((id) => !covering.has(id)));
  }
}

// Terms from a find request still to try, the first being the one searched.
type PendingFind = { terms: string[]; editor: Editor; request: NonNullable<typeof findRequestStore.state> };

export function FindBar({ scoped }: { scoped?: { editor: Editor | null; root: { current: HTMLElement | null } } }) {
  const router = useRouter();
  const { activeEditor } = useActiveEditor();
  const editor = scoped ? scoped.editor : activeEditor?.editor ?? null;
  const isReady = scoped ? !!editor : activeEditor?.isReady ?? false;
  const scope = scoped?.root;
  const acceptsFind = () => {
    const focused = document.activeElement;
    return scope ? !!scope.current?.contains(focused) : !focused?.closest("[data-markdown-document]");
  };
  const acceptsFindRef = useRef(acceptsFind);
  acceptsFindRef.current = acceptsFind;
  const findRequest = useSelector(findRequestStore, (request) => request);
  const pendingFind = useRef<PendingFind | null>(null);
  useEffect(() => router.subscribe("onBeforeNavigate", ({ toLocation }) => {
    const request = findRequestStore.state;
    if (request && (!request.moduleId || toLocation.pathname !== `/${encodeURIComponent(request.moduleId)}`)) {
      clearFindRequest();
      if (pendingFind.current) setSearchTerm("");
      pendingFind.current = null;
    }
  }), [router]);
  // Changes per request, so asking again for the applied term still reveals.
  const [requestCount, setRequestCount] = useState(0);

  const [isOpen, setIsOpen] = useState(false);
  const [showReplace, setShowReplace] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [replaceTerm, setReplaceTerm] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ withReplace: boolean } | null>(null);
  useLayoutEffect(() => {
    if (!focusRequest || !isOpen) return;
    const input = focusRequest.withReplace && replaceInput.current ? replaceInput.current : searchInput.current;
    input?.focus();
    input?.select();
  }, [focusRequest, isOpen]);
  const searchInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);

  const search = useEditorState({
    editor,
    selector: ({ editor }) => {
      if (!editor || editor.isDestroyed) {
        return { count: 0, current: null, applied: null };
      }
      const storage = editor.storage.findAndReplace;
      return {
        count: storage.results.length,
        current: storage.currentIndex,
        // The search term is debounced; this changes once its results are in.
        applied: { caseSensitive: storage.caseSensitive, useRegex: storage.useRegex, term: storage.searchTerm },
      };
    },
  });

  const wasOpen = useRef(false);
  // The bar's fields are the source of truth; a newly opened note picks them up.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (!isOpen) {
      // Closing also cancels a debounced search whose term isn't applied yet.
      // A fresh editor with a closed bar needs no transaction.
      if (wasOpen.current || editor.storage.findAndReplace.searchTerm) editor.commands.clearSearch();
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    editor
      .chain()
      .setCaseSensitive(caseSensitive)
      .setUseRegex(useRegex)
      .setReplaceTerm(replaceTerm)
      .run();
  }, [editor, isOpen, replaceTerm, caseSensitive, useRegex]);

  // Resubmitting the same term would reset the current match, so only send changes.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !isOpen) return;
    editor.commands.setSearchTerm(searchTerm);
  }, [editor, isOpen, searchTerm]);

  // A fresh search marks the first match without selecting it, so reveal it here.
  // Edits also change the results, but must not move the view or unfold. A note
  // that finishes loading counts as fresh, once its saved view is restored.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !isReady) return;

    const pending = pendingFind.current;
    if (pending && (pending.editor !== editor || pending.request !== findRequestStore.state)) {
      pendingFind.current = null;
      return;
    }
    if (pending) {
      // Wait for the requested term's results, then fall back to the next term.
      if (!search?.applied || search.applied.caseSensitive || search.applied.useRegex || search.applied.term !== pending.terms[0]) return;
      if (search.current == null) {
        const [, ...rest] = pending.terms;
        pendingFind.current = rest.length ? { ...pending, terms: rest } : null;
        if (rest.length) {
          setSearchTerm(rest[0]);
          return;
        }
        clearFindRequest();
        const formula = findInInlineMath(editor.state.doc, pending.request.terms);
        if (formula) {
          stopScrollRestore();
          unhide(editor, formula);
          editor.chain().focus().setTextSelection(formula).scrollIntoView().run();
        }
        return;
      }
      pendingFind.current = null;
      clearFindRequest();
      editor.view.dispatch(editor.state.tr.setMeta(FindAndReplacePluginKey, { currentIndex: 0 }));
      // The match, not the restored scroll position, is what to show now.
      stopScrollRestore();
      revealCurrentResult(editor);
      const { results, currentIndex } = editor.storage.findAndReplace;
      const match = results[currentIndex ?? 0];
      if (match) editor.commands.setTextSelection(match);
      return;
    }

    if (search?.current == null) return;
    revealCurrentResult(editor);
  }, [editor, isReady, search?.applied?.term, search?.applied?.caseSensitive, search?.applied?.useRegex, requestCount]);

  const goToNext = () => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.goToNextResult();
    revealCurrentResult(editor);
  };
  const goToPrevious = () => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.goToPreviousResult();
    revealCurrentResult(editor);
  };

  const open = (withReplace: boolean, seedSelection = true) => {
    // Seed the search with a short single-line selection, like most editors.
    if (seedSelection && editor && !editor.isDestroyed) {
      const { from, to, empty } = editor.state.selection;
      const selected = empty ? "" : editor.state.doc.textBetween(from, to);
      if (selected && !selected.includes("\n") && selected.length <= 200) {
        setSearchTerm(selected);
      }
    }

    if (withReplace) setShowReplace(true);
    setIsOpen(true);
    setFocusRequest({ withReplace });
  };

  // Rebound every render, so the handlers see the current state.
  const handlers = useRef({ open, goToNext, goToPrevious });
  handlers.current = { open, goToNext, goToPrevious };
  const canStep = isOpen && !!searchTerm;

  useEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (!acceptsFindRef.current()) return;
      const find = action("find.open");
      const replace = action("find.replace");
      if ((bindsInJS(find, usesNativeMenuShortcuts()) && matchesShortcut(event, find.keys)) || matchesShortcut(event, replace.keys)) {
        event.preventDefault();
        handlers.current.open(matchesShortcut(event, replace.keys));
      } else if (canStep && (matchesShortcut(event, action("find.next").keys) || matchesShortcut(event, action("find.previous").keys))) {
        event.preventDefault();
        if (matchesShortcut(event, action("find.previous").keys)) handlers.current.goToPrevious();
        else handlers.current.goToNext();
      }
    };
    const handleFind = () => {
      if (!acceptsFindRef.current() || document.activeElement?.closest('.pdf-viewer, #pdf-toolbar')) return;
      handlers.current.open(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener(FIND_EVENT, handleFind);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener(FIND_EVENT, handleFind);
    };
  }, [canStep]);

  // Requests run once their note is open and has restored its view.
  useEffect(() => {
    if (scoped || !findRequest || !editor || editor.isDestroyed || !isReady) return;
    if (findRequest.moduleId && findRequest.moduleId !== activeEditor?.moduleId) {
      return;
    }
    if (pendingFind.current?.request === findRequest) return;

    const terms = findRequest.terms.filter(Boolean);
    if (terms.length) {
      setCaseSensitive(false);
      setUseRegex(false);
      setSearchTerm(terms[0]);
      pendingFind.current = { terms, editor, request: findRequest };
      setRequestCount((count) => count + 1);
    } else {
      clearFindRequest();
    }
    open(false, false);
  }, [findRequest, editor, isReady, activeEditor?.moduleId]);

  if (!isOpen || !editor || editor.isDestroyed) return null;

  const hasResults = (search?.count ?? 0) > 0;

  const close = () => {
    pendingFind.current = null;
    clearFindRequest();
    setIsOpen(false);
    if (!editor.isDestroyed) editor.commands.focus();
  };

  const handleKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
    onEnter: () => void,
  ) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Enter") {
      event.preventDefault();
      onEnter();
    }
  };

  const replaceMatches = (all: boolean) => {
    if (!editor.isEditable) return;
    const command = all ? editor.commands.replaceAll : editor.commands.replace;
    const focused = getFocusedSectionRange(editor.state);
    if (!focused) {
      command();
    } else {
      // The command can consume a debounced search term and target a different
      // match from the one currently highlighted. Check the edits it prepares.
      const transaction = editor.captureTransaction(command);
      if (!transaction) return;
      if (changesHiddenContent(transaction, focused)) {
        if (!all) {
          const term = transaction.getMeta(FindAndReplacePluginKey)?.searchTerm;
          if (typeof term === "string") {
            editor.view.dispatch(editor.state.tr.setMeta(FindAndReplacePluginKey, { searchTerm: term, currentIndex: 0 }));
          }
          revealCurrentResult(editor);
          return;
        }
        editor.commands.showDocument();
      }
      editor.view.dispatch(transaction);
    }
    if (!all) revealCurrentResult(editor);
  };
  const replace = () => replaceMatches(false);

  return <FindBarView readOnly={!editor.isEditable} searchInput={searchInput} replaceInput={replaceInput} searchTerm={searchTerm} setSearchTerm={setSearchTerm} replaceTerm={replaceTerm} setReplaceTerm={setReplaceTerm} showReplace={showReplace} setShowReplace={setShowReplace} caseSensitive={caseSensitive} setCaseSensitive={setCaseSensitive} option={{ kind: "regex", pressed: useRegex, onToggle: () => setUseRegex(value => !value) }} search={search ?? null} hasResults={hasResults} goToPrevious={goToPrevious} goToNext={goToNext} close={close} handleKeyDown={handleKeyDown} replace={replace} replaceMatches={replaceMatches} />;
}
