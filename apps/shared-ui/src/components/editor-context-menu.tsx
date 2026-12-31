import type { Editor } from "@tiptap/core";
import { ReactRenderer } from "@tiptap/react";
import { Plugin, Selection, type EditorState, type PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { exitSuggestion } from "@tiptap/suggestion";
import { useRef, useState } from "react";
import { BookPlus, Layers, ListOrdered, Text } from "lucide-react";
import { toast } from "sonner";
import { call, capabilities } from "../lib/backend.ts";
import { convertCardToText } from "@/lib/convert-card";
import { separateCardHistory } from "@/lib/group-card-commands";
import { extractCards } from "@/lib/cards";
import { outline } from "@/lib/outline";
import { sectionNumberingSwitch } from "@/lib/heading-numbering";
import { menuRowClass } from "./ui/surface";
import { EditorContextSurface, pasteClipboard } from "./editor-context-surface";
import { InsertMenu, filterItems, clozeSelectionActions, groupCardActions, type InsertMenuHandle, type InsertCommandOptions } from "./insert-menu";

type Misspelling = { word: string; from: number; to: number; suggestions: string[] };

type ContextMenuProps = {
  editor: Editor;
  options: InsertCommandOptions;
  misspelling: Misspelling | null;
  x: number;
  y: number;
  close: () => void;
  convert?: () => void;
  reviewSection?: () => void;
  numberSection?: { title: string; run: () => void };
};

const WORD_CHARACTER = /[\p{L}\p{M}'’]/u;

// The word under the pointer, if it is ordinary prose the webview spell checks.
function wordAt(state: EditorState, pos: number) {
  const $pos = state.doc.resolve(pos);
  const parent = $pos.parent;
  if (!parent.isTextblock || parent.type.spec.code || $pos.marks().some(mark => mark.type.spec.code)) return null;
  const text = parent.textBetween(0, parent.content.size, undefined, "\ufffc");
  let start = $pos.parentOffset;
  let end = start;
  while (start > 0 && WORD_CHARACTER.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHARACTER.test(text[end])) end++;
  while (start < end && /['’]/.test(text[start])) start++;
  while (end > start && /['’]/.test(text[end - 1])) end--;
  const word = text.slice(start, end);
  const from = $pos.start() + start;
  const to = $pos.start() + end;
  // Nodes inside the paragraph can shift offsets; skip rather than misplace.
  if (!/\p{L}/u.test(word) || state.doc.textBetween(from, to) !== word) return null;
  return { word, from, to };
}

export async function findMisspelling(state: EditorState, pos: number): Promise<Misspelling | null> {
  const word = wordAt(state, pos);
  if (!word) return null;
  try {
    const result = await call<{ suggestions: string[] } | null>("check_spelling", { word: word.word });
    return result && Array.isArray(result.suggestions) ? { ...word, suggestions: result.suggestions } : null;
  } catch (error) {
    console.error("Unable to check spelling:", error);
    return null;
  }
}

// The webview caches its underlines; turning spell checking off and on again
// makes it check the text again, now with the word in the dictionary.
function recheckSpelling(dom: HTMLElement) {
  const previous = dom.getAttribute("spellcheck");
  dom.spellcheck = false;
  requestAnimationFrame(() => {
    if (previous === null) dom.removeAttribute("spellcheck");
    else dom.setAttribute("spellcheck", previous);
  });
}

function SpellingSection({ editor, misspelling, dismiss }: { editor: Editor; misspelling: Misspelling; dismiss: () => void }) {
  const replace = (suggestion: string) => {
    dismiss();
    const { state } = editor.view;
    // Only replace the word if it is still where the menu found it.
    if (!editor.isEditable || state.doc.textBetween(misspelling.from, misspelling.to) !== misspelling.word) return;
    editor.view.dispatch(state.tr.insertText(suggestion, misspelling.from, misspelling.to));
  };
  const add = () => {
    dismiss();
    call("add_to_dictionary", { word: misspelling.word })
      .then(() => recheckSpelling(editor.view.dom))
      .catch(error => toast.error(`Couldn't add “${misspelling.word}” to the dictionary: ${error instanceof Error ? error.message : String(error)}`));
  };
  return (
    <div className="mb-1 flex shrink-0 flex-col">
      {misspelling.suggestions.map(suggestion =>
        <button key={suggestion} type="button" className={`${menuRowClass} font-medium`}
          onMouseDown={event => event.preventDefault()} onClick={() => replace(suggestion)}>
          <span className="truncate">{suggestion}</span>
        </button>)}
      {!misspelling.suggestions.length && <p className="px-2 py-1 text-sm text-muted-foreground">No spelling suggestions</p>}
      <button type="button" className={menuRowClass} onMouseDown={event => event.preventDefault()} onClick={add}>
        <BookPlus className="text-muted-foreground" />
        <span className="truncate">Add to dictionary</span>
      </button>
      <div role="separator" className="-mx-1 my-1 h-px bg-border" />
    </div>
  );
}

function EditorContextMenu({ editor, options, misspelling, x, y, close, convert, reviewSection, numberSection }: ContextMenuProps) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<InsertMenuHandle>(null);
  const items = [...(options.flashcards === false ? [] : [...clozeSelectionActions, ...groupCardActions]).filter(item => item.when?.(editor) && item.title.toLowerCase().includes(query.toLowerCase())), ...filterItems(query, editor, options)];
  if (numberSection && numberSection.title.toLowerCase().includes(query.trim().toLowerCase())) items.unshift({
    group: "Section actions", icon: ListOrdered, title: numberSection.title, hint: "", keywords: [],
    retainSelection: true, run: numberSection.run,
  });
  if (reviewSection && "review section".includes(query.trim().toLowerCase())) items.unshift({
    group: "Card actions", icon: Layers, title: "Review section", hint: "", keywords: [],
    retainSelection: true, run: reviewSection,
  });
  if (convert && "remove flashcard".includes(query.trim().toLowerCase())) items.unshift({
    group: "Card actions", icon: Text, title: "Remove flashcard", hint: "", keywords: [],
    retainSelection: true, run: convert,
  });
  const dismiss = () => {
    close();
    editor.view.focus();
  };
  const clipboard = (command: "cut" | "copy" | "paste") => {
    dismiss();
    // Use the native clipboard event so ProseMirror keeps rich text and images.
    if (command === "paste") void pasteClipboard(editor.view).catch(() => toast.error("Couldn't paste. Use the keyboard paste shortcut."));
    else editor.view.dom.ownerDocument.execCommand(command);
  };
  return (
    <EditorContextSurface linkedList x={x} y={y} query={query} setQuery={setQuery} input={input} hasSelection={!editor.state.selection.empty} clipboard={clipboard} before={misspelling && <SpellingSection editor={editor} misspelling={misspelling} dismiss={dismiss} />}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
        } else if (event.target === input.current && !event.nativeEvent.isComposing && menu.current?.onKeyDown({ event: event.nativeEvent })) {
          // Only the search field drives the command list; buttons keep their own keys.
          event.preventDefault();
        }
        event.stopPropagation();
      }}>
      <InsertMenu embedded notesShortcuts={options.notesShortcuts} focusTarget={input} ref={menu} editor={editor} items={items} command={item => {
        if (!editor.isEditable) { dismiss(); return; }
        // The selection may be a retained text range. Insert at its caret without
        // deleting selected content; slash commands delete only their trigger.
        const position = editor.state.selection.head;
        close();
        if (!item.retainSelection) editor.commands.setTextSelection(position);
        item.run(editor, { from: position, to: position }, options);
      }} />
      {!items.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
    </EditorContextSurface>
  );
}

export function editorContextMenu(editor: Editor, options: InsertCommandOptions, suggestionKey: PluginKey) {
  let renderer: ReactRenderer | null = null;
  let cleanup: (() => void) | null = null;
  let opening = 0;
  const close = () => {
    opening++;
    cleanup?.();
    cleanup = null;
    renderer?.element.remove();
    renderer?.destroy();
    renderer = null;
  };
  const enabled = () => editor.isEditable && !editor.view.dom.hasAttribute("data-native-editor");
  return new Plugin({
    props: {
      handleDOMEvents: {
        // WebKit can collapse the selection on secondary mousedown, before the
        // contextmenu event. Position the selection ourselves in that event.
        mousedown: (_view, event) => {
          if (event.button !== 2 || !enabled()) return false;
          event.preventDefault();
          return true;
        },
        contextmenu: (view, event) => {
          if (!enabled()) return false;
          const hit = view.posAtCoords({ left: event.clientX, top: event.clientY });
          if (!hit) return false;
          event.preventDefault();
          close();
          const selection = view.state.selection;
          const { $from, $to } = selection;
          // The source is one field. Keep its selection when right-clicking within it.
          const inSelectedSource = !selection.empty && $from.sameParent($to) && $from.parent.type.name === "inlineMath" &&
            event.target instanceof Node && view.nodeDOM($from.before())?.contains(event.target);
          if (!inSelectedSource && (selection.empty || !selection.ranges.some(range => hit.pos >= range.$from.pos && hit.pos <= range.$to.pos))) {
            view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(hit.pos))));
          }
          exitSuggestion(view, suggestionKey);
          if (!capabilities.spelling) {
            open(view, event, hit.pos, null);
            return true;
          }
          const request = opening;
          const state = view.state;
          void findMisspelling(state, hit.pos).then(misspelling => {
            // A newer menu, an edit, or a selection change cancelled this one.
            if (request === opening && view.state === state) open(view, event, hit.pos, misspelling);
          });
          return true;
        },
      },
    },
    view: () => ({
      update: (view, previous) => {
        if (!editor.isEditable || !previous.doc.eq(view.state.doc) || !previous.selection.eq(view.state.selection)) close();
      },
      destroy: close,
    }),
  });

  function open(view: EditorView, event: MouseEvent, pos: number, misspelling: Misspelling | null) {
    const review = options.reviewSection;
    const doc = view.state.doc;
    const hit = doc.resolve(pos);
    const heading = review && hit.depth === 1 && hit.parent.type.name === "heading"
      ? outline(doc).find(item => item.pos === hit.before(1)) : undefined;
    const path = heading && [...heading.ancestors.map(item => item.title), heading.title];
    const reviewSection = review && path && extractCards(doc).some(card => path.every((title, i) => card.section[i] === title))
      ? () => review(path, heading?.id ?? undefined) : undefined;

    const headingPos = options.sectionNumbering && hit.depth === 1 && hit.parent.type.name === "heading" ? hit.before(1) : null;
    const numbering = headingPos === null ? null : sectionNumberingSwitch(view.state, headingPos);
    const numberSection = numbering ? { title: numbering.title, run: () => {
      view.dispatch(numbering.transaction());
      view.focus();
    } } : undefined;

    const conversion = options.flashcards !== false && convertCardToText(view.state, pos);
    const convert = conversion ? () => {
      separateCardHistory(view.state, conversion);
      view.dispatch(conversion);
      view.focus();
    } : undefined;
    renderer = new ReactRenderer(EditorContextMenu, {
      editor, props: { editor, options, misspelling, x: event.clientX, y: event.clientY, close, convert, reviewSection, numberSection },
    });
    const element = renderer.element;
    const document = view.dom.ownerDocument;
    document.body.appendChild(element);
    element.querySelector("input")?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      if (event.target instanceof Node && !element.contains(event.target)) close();
    };
    const scroll = (event: Event) => {
      if (event.target instanceof Node && element.contains(event.target)) return;
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("scroll", scroll, true);
    document.defaultView?.addEventListener("resize", close);
    cleanup = () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("scroll", scroll, true);
      document.defaultView?.removeEventListener("resize", close);
    };
  }
}
