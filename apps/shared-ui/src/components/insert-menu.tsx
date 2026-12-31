import { Kbd } from "@/components/ui/kbd";
import { audioPickerAccept } from "@/lib/card-audio";
import { IMAGE_TYPES } from "@/lib/editor-schema/images";
import { menuItemClass, surfaceClass } from "./ui/surface";
import { action, formatKeys } from "@/lib/shortcuts";
import { forwardRef, Fragment, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import {
  ListChecks, ArrowUpToLine, BetweenHorizontalEnd, BetweenHorizontalStart, BetweenVerticalEnd,
  BetweenVerticalStart, BookMinus, BookPlus, Braces, Code, Columns3, CornerDownRight, CornerLeftUp,
  Heading1, Heading2, Heading3, Heading4, Heading5, Heading6, Image, List,
  ListOrdered, ListPlus, ListTodo, Mic, Network, PanelTopClose, Pencil, Quote, Radical, Rows3, Scan, Sigma,
  Table2, Trash2, Type, Volume2, type LucideIcon,
} from "lucide-react";
import type { Editor, Range } from "@tiptap/core";
import { capabilities, isNativeHost } from "@/lib/backend";
import { cardGroupsOf, groupOpener, isCardBlock } from "@/lib/cards";
import { requestOcclusion } from "@/lib/occlusion-request";
import { openTodoCapture } from "./todo/open-capture";
import { cn } from "@/lib/utils";
import { useActiveDescendant } from "@/hooks/use-active-descendant";

export type InsertCommandOptions = {
  // Saves picked images and inserts them at a position, as pasting does.
  insertImages: (editor: Editor, files: File[], position: number) => void;
  insertAudio?: InsertCommandOptions["insertImages"];
  recordAudio?: () => void;
  insertDrawing?: (editor: Editor) => void;
  reviewSection?: (section: string[], heading?: string) => void;
  // Only answer editors opt into the embedded iOS worksheet bridge.
  nativeDrawing?: boolean;
  allowedActions?: readonly string[];
  flashcards?: boolean;
  /** Notes only: the choice does not survive in other documents. */
  sectionNumbering?: boolean;
  sections?: boolean;
  taskLists?: boolean;
  notesShortcuts?: boolean;
};

export type InsertItem = {
  group: string;
  retainSelection?: boolean;
  label?: ReactNode;
  icon?: LucideIcon;
  // Optional, for lists that show where a match lives (the @ menu).
  id?: string;
  detail?: string;
  // Shows a Tab hint while highlighted: the row can be entered.
  expandable?: boolean;
  title: string;
  keywords: string[];
  hint: string;
  notesShortcut?: string;
  when?: (editor: Editor, options?: InsertCommandOptions) => boolean;
  run: (editor: Editor, range: Range, options: InsertCommandOptions) => void;
};


function pickMedia(accept: string, onPick: (files: File[]) => void, audio = false) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = accept;
  input.multiple = true;
  input.hidden = true;
  if (audio) input.dataset.audioPicker = "";
  else input.dataset.imagePicker = "";
  input.addEventListener("change", () => {
    input.remove();
    const files = Array.from(input.files ?? []).filter((file) =>
      audio || IMAGE_TYPES.includes(file.type),
    );
    if (files.length) onPick(files);
  });
  input.addEventListener("cancel", () => input.remove());
  document.body.append(input);
  input.click();
}

// A cloze can start at the caret in a line of its own. Inside a list or block
// card the group is the card, so braces there make none.
function canStartCloze(editor: Editor) {
  const { selection, doc } = editor.state;
  const { $from } = selection;
  return "makeCloze" in editor.commands && selection.empty && isCardBlock($from.parent) && !groupOpener($from.parent) &&
    !$from.parent.type.spec.code && !cardGroupsOf(doc).some(group => $from.pos >= group.from && $from.pos < group.to);
}

// Offered for selected text or a formula, beside the group card actions.
export const clozeSelectionActions: InsertItem[] = [
  { group: "Flashcards", title: "Cloze", notesShortcut: "card.cloze", icon: Braces, keywords: [], hint: "Hide the selection", retainSelection: true,
    when: editor => "makeCloze" in editor.commands && editor.can().makeCloze(),
    run: editor => { editor.chain().focus().makeCloze().run(); } },
  { group: "Flashcards", title: "Edit context", icon: ListPlus, keywords: [], hint: "Show more of the note in review", retainSelection: true,
    when: editor => "editClozeContext" in editor.commands && editor.can().editClozeContext(),
    run: editor => { editor.commands.editClozeContext(); } },
];

// Listed in display order; a group label shows above its first item.
export const groupCardActions: InsertItem[] = (["list", "block"] as const).flatMap(kind => ([
  { group: "Flashcards", title: `Make ${kind} card`, notesShortcut: `card.make.${kind}`, icon: BookPlus, keywords: [], hint: kind === "list" ? "Reveal one by one" : "Reveal together", retainSelection: true, when: editor => editor.can().makeGroupCard(kind), run: editor => { editor.chain().focus().makeGroupCard(kind).run(); } },
  { group: "Flashcards", title: `Remove ${kind} card`, notesShortcut: `card.remove.${kind}`, icon: BookMinus, keywords: [], hint: "Keep question and answer", retainSelection: true, when: editor => editor.can().removeGroupCard(kind), run: editor => { editor.chain().focus().removeGroupCard(kind).run(); } },
]));

const ITEMS: InsertItem[] = [
  ...(["list", "block"] as const).map((kind): InsertItem => ({
    group: "Flashcards", title: kind === "list" ? "List card" : "Block card",
    notesShortcut: `card.insert.${kind}`,
    icon: kind === "list" ? ListOrdered : BookPlus,
    keywords: kind === "list" ? ["list card", "list flashcard", "sequential", "reveal one by one", "::list"] : ["block card", "block flashcard", "multiline", "multi line", "multi-line", "::block"],
    hint: kind === "list" ? "Reveal one by one" : "Reveal together",
    when: editor => editor.can().insertGroupCard(kind),
    run: (editor, range) => { editor.chain().focus().deleteRange(range).insertGroupCard(kind).run(); },
  })),
  {
    group: "Flashcards", title: "Cloze", icon: Braces,
    keywords: ["cloze", "blank", "hide", "fill in", "{{"],
    hint: "Hide a word",
    when: (editor, options) => options?.flashcards !== false && canStartCloze(editor),
    run: (editor, range) => { editor.chain().focus().deleteRange(range).insertContent("{{}}").setTextSelection(range.from + 2).run(); },
  },
  {
    // Adds to the Todo list and leaves nothing in the note. No group: a label
    // would only repeat the name.
    group: "", title: "Add to Todo", icon: ListTodo, keywords: ["todo", "task", "remind"],
    hint: formatKeys(action("todo.add").keys), retainSelection: true,
    // Quick capture belongs to note editors, and the iOS host has none.
    when: (_editor, options) => !!options?.notesShortcuts && !isNativeHost(),
    run: (editor, range) => {
      // Untracked, so undo never brings the command back. On a line made for it, one
      // press of undo then only removes the empty text node: removing that here
      // would erase what another device had typed into it.
      editor.chain().deleteRange(range).setMeta("addToHistory", false).run();
      // Capture reads the caret and selection from the focused note, and returns
      // to them. Focusing through the view leaves the scroll where it is.
      editor.view.focus();
      openTodoCapture();
    },
  },
  {
    group: "Sections",
    title: "Parent section", notesShortcut: "section.parent",
    icon: CornerLeftUp,
    keywords: ["parent", "section", "heading"],
    hint: "",
    when: editor => editor.can().insertSection("parent"),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).insertSection("parent").run(),
  },
  {
    group: "Sections",
    title: "Sibling section",
    icon: Heading1,
    keywords: ["section", "same", "next", "heading"],
    hint: formatKeys(action("section.sibling").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).insertSection("sibling").run(),
  },
  {
    group: "Sections",
    title: "Subsection",
    icon: CornerDownRight,
    keywords: ["section", "child", "nested", "deeper", "heading"],
    hint: formatKeys(action("section.child").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).insertSection("subsection").run(),
  },
  {
    group: "Sections",
    title: "Insert heading above", notesShortcut: "section.headingAbove",
    icon: ArrowUpToLine,
    keywords: ["insert title", "insert heading above", "parent", "adopt"],
    hint: "",
    when: editor => editor.state.selection.$from.depth === 1,
    run: (editor, range) => editor.chain().focus().deleteRange(range).insertHeadingAbove().run(),
  },
  ...[Heading1, Heading2, Heading3, Heading4, Heading5, Heading6].map(
    (icon, index): InsertItem => {
      const level = index + 1;
      return {
        group: "Headings",
        icon,
        title: `Heading ${level}`,
        keywords: [`h${level}`, "heading", "title"],
        hint: formatKeys(action(`heading.${level}`).keys),
        run: (editor, range) =>
          editor
            .chain()
            .focus()
            .deleteRange(range)
            .setNode("heading", { level })
            .run(),
      };
    },
  ),
  {
    group: "Blocks",
    title: "Table", notesShortcut: "block.table",
    icon: Table2,
    keywords: ["table", "grid", "cells"],
    hint: "3 × 3",
    when: (editor) => !editor.isActive("table"),
    run: (editor, range) => editor.chain().focus().deleteRange(range).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    group: "Blocks",
    title: "Bullet list",
    icon: List,
    keywords: ["list", "bullet", "unordered", "ul", "-"],
    hint: formatKeys(action("list.bullet").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleBulletList().run(),
  },
  {
    group: "Blocks",
    title: "Task list",
    icon: ListChecks,
    keywords: ["task", "checkbox", "checklist"],
    hint: "",
    when: (_editor, options) => !!options?.taskLists,
    run: (editor, range) => {
      const chain = editor.chain().focus().deleteRange(range);
      if (!editor.isActive("bulletList")) chain.toggleBulletList();
      chain.updateAttributes("listItem", { checked: false }).run();
    },
  },
  {
    group: "Blocks",
    title: "Numbered list",
    icon: ListOrdered,
    keywords: ["list", "numbered", "ordered", "ol", "1."],
    hint: formatKeys(action("list.ordered").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
  },
  {
    group: "Blocks",
    title: "Code block",
    icon: Code,
    keywords: ["code", "pre", "snippet", "```"],
    hint: formatKeys(action("block.code").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
  },
  {
    group: "Blocks",
    title: "Mermaid diagram", notesShortcut: "block.mermaid",
    icon: Network,
    keywords: ["mermaid", "diagram", "flowchart", "chart", "graph", "sequence"],
    hint: "",
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).setCodeBlock({ language: "mermaid" }).run(),
  },
  {
    group: "Blocks",
    title: "Quote",
    icon: Quote,
    keywords: ["quote", "blockquote", "citation", ">"],
    hint: formatKeys(action("block.quote").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
  },
  {
    group: "Blocks", title: "Drawing", notesShortcut: "block.drawing", icon: Pencil, keywords: ["drawing", "draw", "ink", "pen", "sketch"], hint: "",
    when: (_editor, options) => !!options?.insertDrawing && (capabilities.drawing || !!options.nativeDrawing),
    run: (editor, range, options) => { editor.chain().deleteRange(range).run(); options.insertDrawing?.(editor); },
  },
  {
    group: "Blocks",
    title: "Foldable block",
    icon: PanelTopClose,
    keywords: ["fold", "foldable", "toggle", "example", "collapse", "details", ">>>"],
    hint: formatKeys(action("block.foldable").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).insertFoldableBlock().run(),
  },
  {
    group: "Blocks",
    title: "Image", notesShortcut: "block.image",
    icon: Image,
    keywords: ["image", "picture", "photo", "upload", "file"],
    hint: "",
    run: (editor, range, options) => {
      editor.chain().focus().deleteRange(range).run();
      pickMedia(IMAGE_TYPES.join(","), (files) =>
        options.insertImages(editor, files, editor.state.selection.from),
      );
    },
  },
  {
    group: "Blocks", title: "Audio", icon: Volume2, keywords: ["sound", "mp3"], hint: "",
    when: (_editor, options) => !!options?.insertAudio,
    run: (editor, range, options) => {
      editor.chain().focus().deleteRange(range).run();
      pickMedia(audioPickerAccept, files => options.insertAudio?.(editor, files, editor.state.selection.from), true);
    },
  },
  {
    group: "Blocks", title: "Record audio", icon: Mic, keywords: ["audio", "voice", "microphone", "recording", "sound"], hint: "",
    when: (_editor, options) => !!options?.recordAudio,
    run: (editor, range, options) => {
      editor.chain().focus().deleteRange(range).run();
      options.recordAudio?.();
    },
  },
  {
    group: "Blocks",
    title: "Image occlusion",
    icon: Scan,
    keywords: ["occlusion", "mask", "image occlusion"],
    hint: "Hide parts of a picture",
    // Only notes open the mask editor on the picture they were just given.
    when: (editor, options) => !!options?.notesShortcuts && options.flashcards !== false && "makeCloze" in editor.commands && !isNativeHost(),
    run: (editor, range, options) => {
      editor.chain().focus().deleteRange(range).run();
      pickMedia(IMAGE_TYPES.join(","), (files) => {
        requestOcclusion(editor);
        options.insertImages(editor, files.slice(0, 1), editor.state.selection.from);
      });
    },
  },
  {
    group: "Math",
    title: "Inline math",
    icon: Radical,
    keywords: ["math", "equation", "latex", "formula", "$"],
    hint: formatKeys(action("math.inline").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleInlineMath().run(),
  },
  {
    group: "Math",
    title: "Math block",
    icon: Sigma,
    keywords: ["math", "equation", "latex", "formula", "$$"],
    hint: formatKeys(action("math.block").keys),
    run: (editor, range) =>
      editor.chain().focus().deleteRange(range).toggleMathBlock().run(),
  },
  ...([
    ["Add row above", "addRowBefore", BetweenHorizontalStart], ["Add row below", "addRowAfter", BetweenHorizontalEnd],
    ["Add column left", "addColumnBefore", BetweenVerticalStart], ["Add column right", "addColumnAfter", BetweenVerticalEnd],
    ["Delete row", "deleteRow", Rows3], ["Delete column", "deleteColumn", Columns3],
    ["Toggle header row", "toggleHeaderRow", Heading1], ["Delete table", "deleteTable", Trash2],
  ] as const).map(([title, command, icon]): InsertItem => ({
    group: "Table", title, icon, notesShortcut: `table.${command}`, keywords: ["table", ...title.toLowerCase().split(" ")], hint: "",
    when: (editor) => editor.isActive("table"),
    run: (editor, range) => editor.chain().focus().deleteRange(range)[command]().run(),
  })),
];

export function insertItemHint(item: InsertItem, notesShortcuts = false) {
  return notesShortcuts && item.notesShortcut ? formatKeys(action(item.notesShortcut).keys) : item.hint;
}

// These commands need the note's image/drawing callbacks and insert at the caret.
export const noteInsertShortcuts = ITEMS.filter((item): item is InsertItem & { notesShortcut: string } =>
  item.notesShortcut?.startsWith("block.") === true,
);

export function filterItems(query: string, editor: Editor, options?: InsertCommandOptions) {
  const q = query.toLowerCase().trim();
  const items: InsertItem[] = (options?.notesShortcuts || options?.allowedActions?.includes("Text")) ? [{
    group: "Blocks", title: "Text", notesShortcut: "block.text", icon: Type, keywords: ["text", "paragraph"], hint: "",
    // Turns the block into text, so it is offered only where the block is something else.
    when: editor => !editor.isActive("paragraph"),
    run: (editor, range) => { editor.chain().focus().deleteRange(range).setParagraph().run(); },
  }, ...ITEMS] : ITEMS;
  return items.filter(item => (options?.flashcards !== false || item.group !== "Flashcards") &&
    (options?.sections !== false || item.group !== "Sections") &&
    (!options?.allowedActions || options.allowedActions.includes(item.title)) &&
    (!item.when || item.when(editor, options))).filter(
    (item) =>
      !q || item.title.toLowerCase().includes(q) ||
      item.keywords.some((keyword) => keyword.startsWith(q)),
  );
}

export type InsertMenuProps = {
  embedded?: boolean;
  notesShortcuts?: boolean;
  wide?: boolean;
  focusTarget?: RefObject<HTMLElement | null>;
  items: InsertItem[];
  command: (item: InsertItem, anchor?: InsertItem) => void;
  initialIndex?: number;
  rangeSelectable?: (item: InsertItem) => boolean;
  editor: Editor;
  // A muted line above the list, such as where the user is.
  header?: string;
  preview?: (item: InsertItem | undefined) => ReactNode;
  onHighlight?: (item: InsertItem | undefined) => void;
  empty?: string;
  // Sees each key first with the highlighted item; return true to claim it.
  onKey?: (event: KeyboardEvent, item: InsertItem | undefined) => boolean;
};
export type InsertMenuHandle = {
  onKeyDown: (props: { event: KeyboardEvent }) => boolean;
};

export const InsertMenu = forwardRef<InsertMenuHandle, InsertMenuProps>(
  ({ items, command, editor, embedded = false, notesShortcuts = false, wide = false, focusTarget, header, preview, onHighlight, empty, onKey, initialIndex = 0, rangeSelectable }, ref) => {
    const [selected, setSelected] = useState(initialIndex);
    const [anchor, setAnchor] = useState<number | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const listboxId = useId();
    const optionId = (index: number) => `${listboxId}-${index}`;
    useActiveDescendant(editor, listboxId, items.length ? optionId(selected) : null, focusTarget);

    useLayoutEffect(() => {
      setSelected(initialIndex);
      setAnchor(null);
    }, [items, initialIndex]);
    const highlighted = items[selected];
    const isSelected = (index: number) => index === selected ||
      (anchor !== null && index >= Math.min(anchor, selected) && index <= Math.max(anchor, selected));
    const extendSelection = (index: number) => {
      const item = items[index];
      if (!item || !rangeSelectable?.(item)) return;
      if (highlighted && rangeSelectable(highlighted)) setAnchor(anchor ?? selected);
      setSelected(index);
    };
    useEffect(() => onHighlight?.(highlighted), [onHighlight, highlighted]);

    useEffect(() => {
      const list = listRef.current;
      const option = list?.querySelector<HTMLElement>(`[data-index="${selected}"]`);
      if (!list || !option) return;
      const bounds = list.getBoundingClientRect();
      const row = option.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    }, [items, selected]);

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (onKey?.(event, items[selected])) return true;
        if (!items.length) return false;
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          const step = event.key === "ArrowUp" ? -1 : 1;
          if (rangeSelectable && event.shiftKey) extendSelection(selected + step);
          else {
            setAnchor(null);
            setSelected(index => (index + step + items.length) % items.length);
          }
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = items[selected];
          if (item) command(item, anchor === null ? undefined : items[anchor]);
          return true;
        }
        return false;
      },
    }));

    const side = preview?.(highlighted);
    if (!items.length && !empty && !side) return null;

    return (
      <div
        className={cn(!embedded && surfaceClass, wide ? (side ? "w-[min(30rem,calc(100vw-1rem))]" : "w-[min(18rem,calc(100vw-1rem))]") : !embedded && "w-max max-w-[calc(100vw-1rem)]", !embedded && "p-1", embedded && "flex min-h-0 flex-col")}
        // Keep the editor focused while clicking items.
        onMouseDown={(event) => event.preventDefault()}
      >
        {header && <div data-menu-header="" onPointerEnter={({ currentTarget }) => { currentTarget.title = currentTarget.scrollWidth > currentTarget.clientWidth ? header : ""; }} className="truncate px-1.5 pb-1 text-xs text-muted-foreground">{header}</div>}
        <div className={side ? "grid grid-cols-[minmax(0,1fr)_min(12rem,42%)] items-start gap-1" : "contents"}>
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label="Insert"
            aria-multiselectable={rangeSelectable ? true : undefined}
            // A stable gutter keeps the rows the same width whether or not
            // filtering leaves enough items to scroll.
            className={cn("min-h-0 min-w-0 overflow-y-auto [scrollbar-gutter:stable] [scrollbar-width:thin]",
              wide ? "max-h-[min(12.25rem,var(--suggestion-max-height,12.25rem))]" : "max-h-[min(18rem,var(--suggestion-max-height,18rem))]")}
          >
            {empty && <div role="status" className="px-2 py-1 text-sm text-muted-foreground">{empty}</div>}
            {items.map((item, index) => (
              <Fragment key={item.id ?? item.title}>
                {item.group !== items[index - 1]?.group && (item.group || index > 0) && (
                  // Each option's name says what it is; the label is visual only.
                  <div
                    aria-hidden="true"
                  >
                    {!wide && index > 0 && <div className="my-1 h-px bg-border" />}
                    {item.group && <div className="px-1.5 py-0.5 text-xs text-muted-foreground">{item.group}</div>}
                  </div>
                )}
                <button
                  type="button"
                  role="option"
                  id={optionId(index)}
                  tabIndex={-1}
                  data-index={index}
                  aria-selected={isSelected(index)}
                  className={cn(
                    menuItemClass, "w-full text-left outline-hidden",
                    isSelected(index) && "bg-accent text-accent-foreground",
                    index === selected && anchor !== null && anchor !== selected && "bg-primary/15",
                  )}
                  onMouseMove={event => {
                    if (rangeSelectable && (event.shiftKey || anchor !== null)) return;
                    setSelected(index);
                  }}
                  onClick={event => {
                    if (event.shiftKey && rangeSelectable?.(item)) extendSelection(index);
                    else command(item);
                  }}
                >
                  <span className={cn("flex min-w-0 items-center gap-1.5", wide ? "flex-1" : "mr-auto")}>
                    {item.icon && <item.icon aria-hidden="true" className="size-4 shrink-0" />}
                    <span className="truncate" onPointerEnter={({ currentTarget }) => { currentTarget.title = currentTarget.scrollWidth > currentTarget.clientWidth ? item.title : ""; }}>
                      {item.label ?? item.title}
                    </span>
                  </span>
                  {item.detail && <span onPointerEnter={({ currentTarget }) => { currentTarget.title = currentTarget.scrollWidth > currentTarget.clientWidth ? item.detail ?? "" : ""; }} className={cn("min-w-0 truncate text-xs text-muted-foreground", wide && "max-w-[45%]")}>{item.detail}</span>}
                  {item.expandable && <Kbd aria-hidden="true" className={index === selected ? undefined : "invisible"}>Tab</Kbd>}
                  {insertItemHint(item, notesShortcuts) && (
                    <Kbd className="min-w-0 shrink justify-start overflow-hidden">
                      {insertItemHint(item, notesShortcuts)}
                    </Kbd>
                  )}
                </button>
              </Fragment>
            ))}
          </div>
          {side}
        </div>
      </div>
    );
  },
);
