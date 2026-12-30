import { IS_APPLE } from "./platform.ts";

export type ShortcutAction = {
  id: string;
  title: string;
  keys: string;
  menuId?: string;
  run?: () => void | Promise<void>;
};

// TipTap key notation is also the source for hints and native accelerators.
export const SHORTCUTS: readonly ShortcutAction[] = [
  { id: "navigation.back", title: "Back", keys: "Mod-[", menuId: "navigate-back" },
  { id: "navigation.forward", title: "Forward", keys: "Mod-]", menuId: "navigate-forward" },
  { id: "navigation.notes", title: "Go to Notes", keys: "Alt-n" },
  { id: "navigation.files", title: "Go to Files", keys: "Alt-f" },
  { id: "navigation.questions", title: "Go to Questions", keys: "Alt-q" },
  { id: "navigation.review", title: "Go to Review", keys: "Alt-r" },
  { id: "navigation.cards", title: "Go to Cards", keys: "Alt-c" },
  { id: "navigation.all.cards", title: "Go to Cards in all modules", keys: "Alt-Shift-c" },
  { id: "navigation.statistics", title: "Go to Statistics", keys: "Alt-s" },
  { id: "navigation.todo", title: "Go to Todo", keys: "Alt-t" },
  { id: "navigation.all.files", title: "Go to Files in all modules", keys: "Alt-Shift-f" },
  { id: "navigation.all.questions", title: "Go to Questions in all modules", keys: "Alt-Shift-q" },
  { id: "navigation.all.review", title: "Go to Review in all modules", keys: "Alt-Shift-r" },
  { id: "navigation.all.todo", title: "Go to Todo in all modules", keys: "Alt-Shift-t" },
  { id: "todo.add", title: "Add todo", keys: "Mod-Shift-a" },
  { id: "settings.open", title: "Settings", keys: "Mod-,", menuId: "settings" },
  { id: "module.new", title: "New module", keys: "Mod-n", menuId: "new-module" },
  { id: "module.importAnki", title: "Import cards…", keys: "", menuId: "import-anki" },
  { id: "module.import", title: "Import folder…", keys: "", menuId: "import-folder" },
  { id: "find.open", title: "Find in note", keys: "Mod-f", menuId: "find" },
  { id: "sidebar.toggle", title: "Toggle sidebar", keys: "Mod-d", menuId: "toggle-sidebar" },
  { id: "window.new", title: "New window", keys: "Mod-Shift-n", menuId: "new-window" },
  { id: "window.fullscreen", title: "Full screen", keys: "F11" },
  { id: "review.today", title: "Review today’s cards", keys: "Space Enter" },
  { id: "review.good", title: "Show answer, then Good, in review", keys: "Space Enter" },
  { id: "review.grade", title: "Rate card, in review", keys: "1…4" },
  { id: "review.edit", title: "Edit in note, in review", keys: "e" },
  { id: "review.replay", title: "Replay audio, in review", keys: "r" },
  { id: "review.suspend", title: "Suspend card, in review", keys: "@ !" },
  { id: "review.bury", title: "Bury card until tomorrow, in review", keys: "-" },
  { id: "review.flag", title: "Flag card, in review", keys: "Mod-1…7" },
  { id: "history.undo", title: "Undo", keys: "Mod-z", menuId: "editor-undo" },
  { id: "history.redo", title: "Redo", keys: "Mod-Shift-z", menuId: "editor-redo" },
  { id: "agent.toggle", title: "Show or hide chat", keys: "Mod-j" },
  { id: "pdf.toggle-pane", title: "Show or hide files", keys: "Mod-Shift-d" },
  { id: "pdf.open-beside", title: "Open beside note", keys: "Mod-Alt-o" },
  { id: "pdf.open-fullscreen", title: "Open full screen", keys: "Mod-Shift-o" },
  { id: "pdf.open-files", title: "Open in Files", keys: "Mod-Alt-Shift-o" },
  { id: "pdf.zoom-in", title: "Zoom in PDF", keys: "Mod-Alt-ArrowUp" },
  { id: "pdf.zoom-out", title: "Zoom out PDF", keys: "Mod-Alt-ArrowDown" },
  { id: "pdf.go-to-page", title: "Go to page", keys: "Mod-Alt-p" },
  { id: "pdf.crop-question", title: "Crop question", keys: "Mod-Alt-q" },
  { id: "pdf.annotate-area", title: "Annotate area", keys: "Mod-Alt-h" },
  { id: "pdf.select-region", title: "Quote region", keys: "Mod-Shift-x" },
  { id: "pdf.quote.insert", title: "Insert PDF quote", keys: "Mod-Enter" },
  { id: "pdf.tool.select", title: "Select PDF text", keys: "v" },
  { id: "pdf.tool.pen", title: "Pen", keys: "p" },
  { id: "pdf.tool.text", title: "Text box", keys: "t" },
  { id: "pdf.tool.pan", title: "Pan PDF", keys: "h" },
  { id: "pdf.tool.eraser", title: "Eraser", keys: "e" },
  { id: "pdf.page.previous", title: "Previous PDF page", keys: "PageUp" },
  { id: "pdf.page.next", title: "Next PDF page", keys: "PageDown" },
  { id: "pdf.quote.text", title: "Quote PDF text", keys: "q" },
  { id: "pdf.comment.text", title: "Comment on PDF text", keys: "c" },
  { id: "palette.open", title: "Search modules and commands", keys: "Mod-k" },
  { id: "section.sibling", title: "New section", keys: "Mod-Alt-s" },
  { id: "section.child", title: "Subsection", keys: "Mod-Alt-d" },
  { id: "section.fold", title: "Fold section", keys: "Mod-Alt-[" },
  { id: "section.unfold", title: "Unfold section", keys: "Mod-Alt-]" },
  { id: "math.inline", title: "Inline math", keys: "Mod-Shift-m" },
  { id: "math.block", title: "Math block", keys: "Mod-Alt-m" },
  { id: "link.edit", title: "Add a link", keys: "Mod-l" },
  { id: "link.open", title: "Open link", keys: "Mod-click" },
  { id: "text.bold", title: "Bold", keys: "Mod-b" },
  { id: "text.italic", title: "Italic", keys: "Mod-i" },
  { id: "text.underline", title: "Underline", keys: "Mod-u" },
  { id: "text.strike", title: "Strikethrough", keys: "Mod-Shift-s" },
  { id: "text.code", title: "Code", keys: "Mod-e" },
  { id: "text.highlight", title: "Highlight", keys: "Mod-Shift-h" },
  { id: "card.cloze", title: "Cloze", keys: "Mod-Shift-c" },
  { id: "list.bullet", title: "Bullet list", keys: "Mod-Shift-8" },
  { id: "list.ordered", title: "Numbered list", keys: "Mod-Shift-7" },
  { id: "block.code", title: "Code block", keys: "Mod-Alt-c" },
  { id: "block.foldable", title: "Foldable block", keys: "Mod-Alt-Shift-f" },
  { id: "block.quote", title: "Quote", keys: "Mod-Shift-b" },
  { id: "find.replace", title: "Find and replace", keys: "Mod-Alt-f" },
  { id: "find.next", title: "Next match", keys: "Mod-g" },
  { id: "find.previous", title: "Previous match", keys: "Mod-Shift-g" },
  { id: "block.insert", title: "Insert a block", keys: "/" },
  { id: "latex.compile", title: "Recompile LaTeX", keys: "Mod-Shift-Enter" },
  { id: "latex.preview", title: "Toggle PDF preview", keys: "Mod-Alt-v" },
  { id: "latex.files", title: "Switch project file", keys: "Mod-Alt-j" },
  { id: "latex.new-file", title: "New file", keys: "Mod-Alt-n" },
  { id: "latex.add-files", title: "Add images or files", keys: "Mod-Alt-u" },
  { id: "latex.comment", title: "Toggle line comment", keys: "Mod-/" },
  { id: "latex.error", title: "Jump to next LaTeX error", keys: "F8" },
  { id: "latex.download", title: "Download PDF", keys: "Mod-Alt-Shift-d" },
  { id: "latex.show-pdf", title: "Show in PDF", keys: "Mod-Shift-j" },
  { id: "heading.1", title: "Heading 1", keys: "Mod-Alt-1" },
  { id: "heading.2", title: "Heading 2", keys: "Mod-Alt-2" },
  { id: "heading.3", title: "Heading 3", keys: "Mod-Alt-3" },
  { id: "heading.4", title: "Heading 4", keys: "Mod-Alt-4" },
  { id: "heading.5", title: "Heading 5", keys: "Mod-Alt-5" },
  { id: "heading.6", title: "Heading 6", keys: "Mod-Alt-6" },
  { id: "block.text", title: "Text", keys: "Mod-Alt-0" },
  { id: "section.parent", title: "Parent section", keys: "Mod-Alt-Shift-s" },
  { id: "section.headingAbove", title: "Insert heading above", keys: "Mod-Alt-Shift-a" },
  { id: "block.table", title: "Table", keys: "Mod-Alt-Shift-t" },
  { id: "block.mermaid", title: "Mermaid diagram", keys: "Mod-Alt-Shift-m" },
  { id: "block.drawing", title: "Drawing", keys: "Mod-Alt-Shift-y" },
  { id: "block.image", title: "Image", keys: "Mod-Alt-Shift-i" },
  { id: "card.insert.list", title: "List card", keys: "Mod-Alt-Shift-1" },
  { id: "card.insert.block", title: "Block card", keys: "Mod-Alt-Shift-2" },
  { id: "card.make.list", title: "Make list card", keys: "Mod-Alt-Shift-3" },
  { id: "card.make.block", title: "Make block card", keys: "Mod-Alt-Shift-4" },
  { id: "card.remove.list", title: "Remove list card", keys: "Mod-Alt-Shift-5" },
  { id: "card.remove.block", title: "Remove block card", keys: "Mod-Alt-Shift-6" },
  { id: "card.joinClozes", title: "Join clozes", keys: "Mod-Alt-Shift-c" },
  { id: "card.makeNote", title: "Make one note", keys: "Mod-Alt-Shift-n" },
  { id: "table.addRowBefore", title: "Add row above", keys: "Mod-Alt-Shift-ArrowUp" },
  { id: "table.addRowAfter", title: "Add row below", keys: "Mod-Alt-Shift-ArrowDown" },
  { id: "table.addColumnBefore", title: "Add column left", keys: "Mod-Alt-Shift-ArrowLeft" },
  { id: "table.addColumnAfter", title: "Add column right", keys: "Mod-Alt-Shift-ArrowRight" },
  { id: "table.deleteRow", title: "Delete row", keys: "Mod-Alt-Shift-r" },
  { id: "table.deleteColumn", title: "Delete column", keys: "Mod-Alt-Shift-k" },
  { id: "table.toggleHeaderRow", title: "Toggle header row", keys: "Mod-Alt-Shift-h" },
  { id: "table.deleteTable", title: "Delete table", keys: "Mod-Alt-Shift-x" },
  { id: "table.mergeCells", title: "Merge cells", keys: "Mod-Alt-Shift-j" },
  { id: "table.splitCell", title: "Split cell", keys: "Mod-Alt-Shift-p" },
  { id: "table.align.left", title: "Align left", keys: "Mod-Alt-Shift-7" },
  { id: "table.align.center", title: "Align center", keys: "Mod-Alt-Shift-8" },
  { id: "table.align.right", title: "Align right", keys: "Mod-Alt-Shift-9" },
];

export function action(id: string): ShortcutAction {
  const entry = SHORTCUTS.find((entry) => entry.id === id);
  if (!entry) throw new Error(`Unknown shortcut action: ${id}`);
  return entry;
}

export function formatKeys(keys: string, apple = IS_APPLE): string {
  const names: Record<string, string> = {
    ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
    Escape: "Esc", PageUp: "PgUp", PageDown: "PgDn",
    ...(apple
      ? { Mod: "⌘", Alt: "⌥", Shift: "⇧", Control: "⌃", Enter: "↵", Backspace: "⌫" }
      : { Mod: "Ctrl", Alt: "Alt", Shift: "Shift", Control: "Ctrl", Enter: "Enter", Backspace: "Backspace" }),
  };
  return keys.split(" ").map(stroke => {
    // A trailing hyphen can itself be the key, as in Mod--.
    const parts = stroke.replace(/(^|-)-$/, "$1−").split("-");
    return parts.map(key => names[key] ?? (key.length === 1 ? key.toUpperCase() : key)).join(apple ? "" : "+");
  }).join(" ");
}

export function matchesShortcut(event: KeyboardEvent, keys: string): boolean {
  if (!keys || keys.includes(" ")) return false;
  const parts = keys.split("-");
  const key = parts.pop()!;
  return (event.metaKey || event.ctrlKey) === parts.includes("Mod") &&
    event.altKey === parts.includes("Alt") && event.shiftKey === parts.includes("Shift") &&
    (event.key.toLowerCase() === key.toLowerCase() || event.code === `Key${key.toUpperCase()}`);
}

export function bindsInJS(entry: ShortcutAction, nativeMenu: boolean): boolean {
  return !nativeMenu || !entry.menuId;
}

export const HOME_ACTION_IDS = ["block.insert", "block.foldable", "module.new", "find.open", "palette.open", "link.edit", "section.sibling", "section.fold", "section.unfold", "math.inline", "sidebar.toggle"] as const;

// PDF commands may run from the adjacent note cursor, but never from find,
// page-number fields, unrelated editors, or portalled menus and dialogs.
export function acceptsPdfShortcut(event: KeyboardEvent, scopes: readonly (Element | null)[], allowScopedEditor = false): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing) return false;
  const target = event.target;
  if (!(target instanceof Element)) return false;
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], input, textarea, select, [role="textbox"]:not(.ProseMirror)')) return false;
  if (target !== document.body && !scopes.some(scope => scope?.contains(target))) return false;
  const editable = target.closest('[contenteditable="true"]');
  return !editable || editable.matches('.ProseMirror') && (allowScopedEditor || !!editable.closest('[data-pdf-note]'));
}

/** Like a reader's shortcut, but also from anywhere in the side panel, so it can switch tabs. */
export function acceptsPanelShortcut(event: KeyboardEvent, scopes: readonly (Element | null)[], allowScopedEditor = false): boolean {
  const target = event.target;
  if (target instanceof Element && target.closest("[data-side-panel]") && !target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))
    return !event.defaultPrevented && !event.repeat && !event.isComposing;
  return acceptsPdfShortcut(event, scopes, allowScopedEditor);
}

const OVERLAYS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="search"], [role="combobox"], [data-editor-context-menu]';
const FIELDS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .ProseMirror, [role="textbox"], [role="searchbox"]';

// A window the user writes in (`data-holds-shortcuts`) keeps app shortcuts to
// itself, including from listeners that run before it and from the native menu.
export function shortcutsHeld() {
  return !!document.querySelector("[data-holds-shortcuts]");
}

// WebKit may clear isComposing before the keydown that confirms an IME candidate.
export function isComposingKey(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229;
}

export function acceptsAppShortcut(event: KeyboardEvent, allowNoteEditor = false) {
  if (event.defaultPrevented || event.repeat || isComposingKey(event)) return false;
  const blocked = (target: Element) => {
    if (target.closest(OVERLAYS)) return true;
    const field = target.closest(FIELDS);
    return !!field && !(allowNoteEditor && (field.matches('.ProseMirror') && field.closest('[data-pdf-note]')
      // A dead key in the Todo composer is typing: leaving would drop the draft.
      || event.key !== "Dead" && field.closest('[data-section-shortcuts]')));
  };
  if (event.composedPath().some(target => target instanceof Element && blocked(target))) return false;
  if (document.activeElement && blocked(document.activeElement)) return false;
  // Portalled menus/dialogs can be open before they receive keyboard focus.
  return !Array.from(document.querySelectorAll(OVERLAYS)).some(element => element.getClientRects().length > 0);
}
