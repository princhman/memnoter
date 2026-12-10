import { toast } from "sonner";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Image, Table, Link, MessageSquarePlus, Pilcrow, Heading, FilePlus2, Footprints } from "lucide-react";
import * as commands from "@stll/folio-core/prosemirror";
import type { Command } from "@tiptap/pm/state";
import { EditorContextSurface, editorContextListClass, pasteClipboard } from "@/components/editor-context-surface";
import { tableActions } from "@/components/table-bubble-actions";
import { Kbd } from "@/components/ui/kbd";
import { formatKeys } from "@/lib/shortcuts";
import { findMisspelling } from "@/components/editor-context-menu";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from "@/components/ui/dropdown-menu";
import { replaceWordText } from "./story-edit";
import { WordImageMenuItems, tableCommands } from "./toolbar/context-tools";
import type { WordControlsProps } from "./toolbar/shared";

export function WordContextMenu({ editor, selection, disabled, run, onImage, onLink, onComment, onImageSize, onImageProperties, onReplaceImage }: Pick<WordControlsProps, "editor" | "selection" | "disabled" | "onComment"> & {
  run: (command: Command) => void; onImage: () => void; onLink: () => void; onImageSize: () => void; onImageProperties: () => void; onReplaceImage: () => void;
}) {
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
  const state = editor.current?.getEditorRef()?.getActiveView()?.state;
  if (!state) return null;
  const perform = (action: () => void) => { close(); action(); };
  const rows = [
    { group: "Style", label: "Paragraph", icon: <Pilcrow />, action: () => run(commands.applyStyle("Normal")) },
    ...[1, 2, 3, 4, 5, 6].map(level => ({ group: "Style", label: `Heading ${level}`, icon: <Heading />, action: () => run(commands.applyStyle(`Heading${level}`)) })),
    { group: "Insert", label: "Image", icon: <Image />, action: onImage },
    { group: "Insert", label: "Table", icon: <Table />, action: () => run(commands.insertTable(3, 3)) },
    { group: "Insert", label: "Page break", icon: <FilePlus2 />, action: () => run(commands.insertPageBreak) },
    { group: "Insert", label: "Link", icon: <Link />, hint: "Mod-l", action: onLink },
    { group: "Insert", label: "Comment", icon: <MessageSquarePlus />, hint: "Mod-Alt-m", action: onComment },
    { group: "Insert", label: "Footnote", icon: <Footprints />, action: () => { const notes = editor.current?.getEditor()?.getDocument()?.package.footnotes ?? []; run(commands.singletonManager.requireCommand("insertFootnote")(Math.max(0, ...notes.map(note => note.id)) + 1)); } },
    ...(commands.getTableContext(state).isInTable ? tableActions.map(([label, name, icon]) => {
      const command = commands.singletonManager.requireCommand(tableCommands[name])();
      return { group: "Table", label, icon, action: () => run(command), disabled: !command(state) };
    }) : []),
  ];
  const filtered = rows.filter(row => row.label.toLowerCase().includes(query.toLowerCase()));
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
    if (event.key === "Enter" && event.target === input.current && filtered[0]) { event.preventDefault(); perform(filtered[0].action); }
    event.stopPropagation();
  }}>
    <div className={editorContextListClass}>
    {spelling && <div className="px-1 pb-1">{spelling.suggestions.map(suggestion => <button key={suggestion} className="block w-full rounded-md px-2 py-1 text-left text-sm hover:bg-accent" onClick={() => perform(() => { const current = editor.current?.getEditorRef()?.getActiveView()?.state; if (current?.doc.textBetween(spelling.from, spelling.to) === spelling.word) replaceWordText(editor, { from: spelling.from, to: spelling.to, text: suggestion }); })}>{suggestion}</button>)}</div>}
    {filtered.map((row, index) => <div key={row.label}>
      {row.group !== filtered[index - 1]?.group && <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground">{row.group}</p>}
      <button data-context-action type="button" disabled={disabled || ("disabled" in row && row.disabled === true)} className="mx-1 flex w-[calc(100%-8px)] items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent focus-visible:bg-accent outline-none disabled:opacity-40 [&>svg]:size-4 [&>svg]:text-muted-foreground" onMouseDown={event => event.preventDefault()} onClick={() => perform(row.action)}>{row.icon}<span className="flex-1">{row.label}</span>{"hint" in row && row.hint && <Kbd className="min-w-0 shrink truncate">{formatKeys(row.hint)}</Kbd>}</button>
    </div>)}
    {state.selection.$from.nodeAfter?.type.name === "image" && !query && <DropdownMenu><DropdownMenuTrigger className="px-3 py-1 text-left text-sm">Image actions</DropdownMenuTrigger><DropdownMenuContent><WordImageMenuItems onAction={close} editor={editor} disabled={disabled} run={command => { close(); run(command); }} onImageSize={() => perform(onImageSize)} onImageProperties={() => perform(onImageProperties)} onReplaceImage={() => perform(onReplaceImage)} /></DropdownMenuContent></DropdownMenu>}
    {!filtered.length && <p className="px-3 py-2 text-sm text-muted-foreground">No matching commands</p>}
    </div>
  </EditorContextSurface>, document.body);
}
