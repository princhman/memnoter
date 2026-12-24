import { selectedWordImage } from "./image-selection";
import { wordKeys, wordStyleKeys } from "./shortcuts";
import { insertWordNote } from "./toolbar/insert-layout";
import { isTableOfContentsPosition, updateTableOfContents } from "./table-of-contents";
import { toast } from "sonner";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Subtitles, ChevronRight, ExternalLink, Heading1, Heading2, Heading3, Heading4, Heading5, Heading6,
  Image, Link, ListTree, MessageSquarePlus, NotebookPen, PanelTopClose, Pencil, Pilcrow,
  SpellCheck, Table2, Unlink,
} from "lucide-react";
import * as commands from "@stll/folio-core/prosemirror";
import { TextSelection, type Command } from "@tiptap/pm/state";
import { EditorContextSurface, editorContextListClass, pasteClipboard } from "@/components/editor-context-surface";
import { tableActions } from "@/components/table-bubble-actions";
import { Kbd } from "@/components/ui/kbd";
import { openLink } from "@/lib/link-editor";
import { selectWordLink } from "./link-menu";
import { cn } from "@/lib/utils";
import { formatKeys } from "@/lib/shortcuts";
import { findMisspelling } from "@/components/editor-context-menu";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { menuRowClass } from "@/components/ui/surface";
import { captionCommandLabel } from "./caption";
import { replaceWordText } from "./story-edit";
import { wordImageActions, tableCommands } from "./toolbar/context-tools";
import { useEditWordDrawing } from "./drawing";
import type { WordControlsProps } from "./toolbar/shared";

type ContextRow = { group: string; icon: ReactNode } & (
  { kind: "action"; label: string; action: () => void; hint?: string; disabled?: boolean; destructive?: boolean } |
  { kind: "submenu"; label: string; children: { label: string; icon: ReactNode; action: () => void }[] }
);

export function WordContextMenu({ applyStyle, editor, selection, disabled, run, onImage, onLink, onComment, onCaption, onImageSize, onImageProperties, onReplaceImage }: Pick<WordControlsProps, "editor" | "selection" | "disabled" | "onComment"> & {
  applyStyle: (level: number) => void;
  onCaption: (tablePos?: number) => void;
  run: (command: Command) => void; onImage: () => void; onLink: () => void; onImageSize: () => void; onImageProperties: () => void; onReplaceImage: () => void;
}) {
  const onEditDrawing = useEditWordDrawing(editor);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [query, setQuery] = useState("");
  const [spelling, setSpelling] = useState<Awaited<ReturnType<typeof findMisspelling>>>(null);
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const close = () => { generation.current++; setPosition(null); editor.current?.focus(); };
  useEffect(() => {
    const host = editor.current?.getScrollRoot()?.closest(".word-editor");
    if (!host) return;
    const open = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const data: unknown = event.detail;
      if (!data || typeof data !== "object" || !("x" in data) || !("y" in data) || typeof data.x !== "number" || typeof data.y !== "number") return;
      const opening = ++generation.current;
      setQuery(""); setSpelling(null); setPosition({ x: data.x, y: data.y });
      const state = editor.current?.getEditorRef()?.getActiveView()?.state;
      if (state) void findMisspelling(state, state.selection.from).then(result => { if (opening === generation.current) setSpelling(result); });
    };
    const dismiss = (event: Event) => { if (event.target instanceof Element && !event.target.closest('[data-editor-context-menu], [data-slot="dropdown-menu-content"]')) { generation.current++; setPosition(null); } };
    host.addEventListener("word-context-menu", open);
    document.addEventListener("pointerdown", dismiss);
    return () => { host.removeEventListener("word-context-menu", open); document.removeEventListener("pointerdown", dismiss); };
  }, [editor, selection]);
  if (!position) return null;
  const view = editor.current?.getEditorRef()?.getActiveView();
  const state = view?.state;
  if (!state) return null;
  const perform = (action: () => void) => { close(); action(); };
  const rows: ContextRow[] = [];
  const add = (group: string, label: string, icon: ReactNode, action: () => void, hint?: string) => rows.push({ kind: "action", group, label, icon, action, hint });
  const image = selectedWordImage(state.selection);
  const followingHref: unknown = state.selection.$from.nodeAfter?.marks.find(mark => mark.type.name === "hyperlink")?.attrs.href;
  const link = commands.getHyperlinkAttrs(state) ?? (typeof followingHref === "string" ? { href: followingHref } : null);
  const textSelected = state.selection instanceof TextSelection && !state.selection.empty;
  if (image) rows.push(...wordImageActions({ editor, disabled, run, onCaption, onImageSize, onImageProperties, onReplaceImage, onEditDrawing }).map(action => ({ ...action, group: "Image" })));
  if (link) {
    add("Link", "Open link", <ExternalLink />, () => openLink(link.href));
    add("Link", "Edit link", <Pencil />, onLink, wordKeys.link);
    add("Link", "Remove link", <Unlink />, () => { if (view && selectWordLink(view, link.href)) run(commands.removeHyperlink); });
  }
  const table = commands.getTableContext(state);
  const tableCaption = table.tablePos !== undefined && captionCommandLabel(editor.current, table.tablePos);
  if (tableCaption) add("Table", tableCaption, <Subtitles />, () => onCaption(table.tablePos), wordKeys.caption);
  if (table.isInTable) rows.push(...tableActions.map(([label, name, icon]): ContextRow => {
    const command = commands.singletonManager.requireCommand(tableCommands[name])();
    return { kind: "action", group: "Table", label, icon, action: () => run(command), disabled: !command(state), destructive: name === "deleteRow" || name === "deleteColumn" || name === "deleteTable" };
  }));
  if (isTableOfContentsPosition(editor.current, state.selection.from)) {
    add("Contents", "Update table of contents", <ListTree />, () => updateTableOfContents(editor.current, state.selection.from));
  }
  if (textSelected) {
    add("Selection", "Comment", <MessageSquarePlus />, onComment, wordKeys.comment);
    if (!link) add("Selection", "Link", <Link />, onLink, wordKeys.link);
  }
  add("Insert", "Image", <Image />, onImage, wordKeys.image);
  add("Insert", "Table", <Table2 />, () => run(commands.insertTable(3, 3)), wordKeys.table);
  add("Insert", "Page break", <PanelTopClose />, () => run(commands.insertPageBreak), wordKeys.pageBreak);
  if (!textSelected && !link) add("Insert", "Link", <Link />, onLink, wordKeys.link);
  if (!textSelected) add("Insert", "Comment", <MessageSquarePlus />, onComment, wordKeys.comment);
  add("Insert", "Footnote", <NotebookPen />, () => insertWordNote(editor, run, "footnote"), wordKeys.footnote);
  add("Style", "Paragraph", <Pilcrow />, () => applyStyle(0), wordStyleKeys[0]);
  [Heading1, Heading2, Heading3, Heading4, Heading5, Heading6].forEach((Icon, index) => {
    const level = index + 1;
    add("Style", `Heading ${level}`, <Icon />, () => applyStyle(level), wordStyleKeys[level]);
  });
  const matches = (label: string) => label.toLowerCase().includes(query.toLowerCase());
  const filtered = rows.filter(row => matches(row.label) || row.kind === "submenu" && row.children.some(child => matches(child.label)));
  return createPortal(<EditorContextSurface {...position} query={query} setQuery={setQuery} input={input} hasSelection={!state.selection.empty} clipboard={command => { close();
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (command === "paste" && view) void pasteClipboard(view).catch(() => toast.error("Couldn't paste. Use the keyboard paste shortcut."));
      else document.execCommand(command);
    }} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); close(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-context-action]:not(:disabled)'));
      const index = buttons.findIndex(button => button === event.target);
      const next = event.key === "ArrowDown" ? (index + 1) % buttons.length : (index <= 0 ? buttons.length : index) - 1;
      if (buttons[next]) { event.preventDefault(); buttons[next].focus(); }
    }
    if (event.key === "Enter" && event.target === input.current && filtered[0]) { event.preventDefault(); !disabled && filtered[0].kind === "action" && !filtered[0].disabled && perform(filtered[0].action); }
    event.stopPropagation();
  }}>
    <div className={editorContextListClass}>
    {spelling && <div>{spelling.suggestions.map(suggestion => <button key={suggestion} type="button" className={menuRowClass} onClick={() => perform(() => { const current = editor.current?.getEditorRef()?.getActiveView()?.state; if (current?.doc.textBetween(spelling.from, spelling.to) === spelling.word) replaceWordText(editor, { from: spelling.from, to: spelling.to, text: suggestion }); })}><SpellCheck aria-hidden="true" className="size-4 shrink-0" />{suggestion}</button>)}</div>}
    {filtered.map((row, index) => <div key={`${row.group}-${row.label}`}>
      {row.group !== filtered[index - 1]?.group && <>{(index > 0 || !!spelling?.suggestions.length) && <DropdownMenuSeparator />}<p className="px-1.5 py-1 text-xs text-muted-foreground">{row.group}</p></>}
      {row.kind === "submenu" ? <DropdownMenu><DropdownMenuTrigger render={<button data-context-action type="button" disabled={disabled} className={cn(menuRowClass, "data-popup-open:bg-accent data-popup-open:text-accent-foreground")} />}>
        <ContextIcon>{row.icon}</ContextIcon><span className="flex-1 text-left">{row.label}</span><ChevronRight aria-hidden="true" className="size-4 shrink-0" />
      </DropdownMenuTrigger><DropdownMenuContent side="right">
        {row.children.filter(child => matches(row.label) || matches(child.label)).map(child => <DropdownMenuItem key={child.label} disabled={disabled} onClick={() => perform(child.action)}><ContextIcon>{child.icon}</ContextIcon>{child.label}</DropdownMenuItem>)}
      </DropdownMenuContent></DropdownMenu> : <button data-context-action type="button" disabled={disabled || row.disabled} className={cn(menuRowClass, row.destructive && "text-destructive enabled:hover:bg-destructive/10 enabled:hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive dark:enabled:hover:bg-destructive/20 dark:focus-visible:bg-destructive/20")} onMouseDown={event => event.preventDefault()} onClick={() => perform(row.action)}><ContextIcon>{row.icon}</ContextIcon><span className="flex-1">{row.label}</span>{row.hint && <Kbd className="ml-auto">{formatKeys(row.hint)}</Kbd>}</button>}
    </div>)}
    {!filtered.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
    </div>
  </EditorContextSurface>, document.body);
}

function ContextIcon({ children }: { children: ReactNode }) {
  return <span aria-hidden="true" className="inline-flex size-4 shrink-0 items-center justify-center [&>svg]:size-4 [&_.table-delete-icon>svg:first-child]:size-4">{children}</span>;
}
