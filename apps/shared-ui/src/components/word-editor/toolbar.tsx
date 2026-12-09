import { Suspense, createContext, useContext, useRef, useState, type ReactNode, type RefObject } from "react";
import { FolioUIProvider, type DocxEditorRef, type EditorMode } from "@stll/folio-react";
import { HyperlinkDialog, InsertTableDialog, PageSetupDialog, InsertSymbolDialog } from "@stll/folio-react/dialogs";
import { setSpaceBefore, setSpaceAfter } from "@stll/folio-core/prosemirror/commands/paragraph";
import * as commands from "@stll/folio-core/prosemirror";
import type { Command } from "@tiptap/pm/state";
import { Undo2, Redo2, Bold, Italic, Underline, Strikethrough, Link, Image, Table, AlignLeft, List, ListOrdered, IndentDecrease, IndentIncrease, RemoveFormatting, Minus, Plus, MessageSquare, MoreHorizontal, ChevronDown, Highlighter, Baseline } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";

type Selection = Parameters<NonNullable<import("@stll/folio-react").DocxEditorProps["onSelectionChange"]>>[0];
const WordFocus = createContext<() => HTMLElement | false>(() => false);
function Menu({ label, children, icon }: { label: string; children: ReactNode; icon?: ReactNode }) {
  const finalFocus = useContext(WordFocus);
  return <DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label={label} />}>{icon ?? label}<ChevronDown className="size-3" /></DropdownMenuTrigger><DropdownMenuContent finalFocus={finalFocus}>{children}</DropdownMenuContent></DropdownMenu>;
}
export function WordToolbar({ editor, selection, mode, setMode, disabled, outline, setOutline, ruler, setRuler, comments, setComments }: { editor: RefObject<DocxEditorRef | null>; selection: Selection; mode: EditorMode; setMode: (mode: EditorMode) => void; disabled: boolean; outline: boolean; setOutline: (value: boolean) => void; ruler: boolean; setRuler: (value: boolean) => void; comments: boolean; setComments: (value: boolean) => void }) {
  const [dialog, setDialog] = useState<"link" | "table" | "page" | "comment" | "symbol" | null>(null);
  const [comment, setComment] = useState("");
  const [zoom, setZoom] = useState(100);
  const imageInput = useRef<HTMLInputElement>(null);
  const run = (command: Command) => {
    const engine = editor.current?.getEditor();
    if (engine) { engine.executeCommand(command); engine.focus(); }
  };
  const state = editor.current?.getEditor()?.getState();
  const table = state ? commands.getTableContext(state) : null;
  const size = (selection?.textFormatting.fontSize ?? 24) / 2;
  const font = selection?.textFormatting.fontFamily?.ascii ?? "Arial";
  const item = (label: string, action: () => void, style?: React.CSSProperties) => <DropdownMenuItem key={label} onClick={action} style={style}>{label}</DropdownMenuItem>;
  const tool = (label: string, icon: ReactNode, command: Command, active?: boolean, hint?: string) => <ToolButton key={label} label={label} hint={hint} pressed={active} disabled={disabled || mode === "viewing"} onClick={() => run(command)}>{icon}</ToolButton>;
  const download = async () => {
    const bytes = await editor.current?.save();
    if (!bytes) return;
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "Document.docx"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}><FolioUIProvider><div role="toolbar" aria-label="Word formatting" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 bg-background px-2 py-1" onMouseDown={event => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
    <div className="flex items-center gap-0.5"><ToolButton label="Undo" hint="Ctrl+Z" disabled={disabled} onClick={() => editor.current?.undo()}><Undo2 /></ToolButton><ToolButton label="Redo" hint="Ctrl+Shift+Z" disabled={disabled} onClick={() => editor.current?.redo()}><Redo2 /></ToolButton></div>
    <Menu label={selection?.styleId ?? "Normal"}>{["Normal", "Title", "Subtitle", "Heading1", "Heading2", "Heading3"].map((style, index) => item(style.replace(/Heading(\d)/, "Heading $1"), () => run(commands.applyStyle(style)), { fontWeight: index > 2 ? 600 : 400, fontSize: index === 1 ? 24 : index === 3 ? 20 : 14 }))}</Menu>
    <Menu label={font}>{["Arial", "Calibri", "Cambria", "Times New Roman", "Courier New", "Georgia", "Verdana"].map(name => item(name, () => run(commands.setFontFamily(name)), { fontFamily: name }))}</Menu>
    <div className="flex items-center"><ToolButton label="Decrease font size" disabled={disabled} onClick={() => run(commands.setFontSize(Math.max(2, size - 1)))}><Minus /></ToolButton><Menu label={`${size}`}>{[8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72].map(value => item(`${value}`, () => run(commands.setFontSize(value))))}</Menu><ToolButton label="Increase font size" disabled={disabled} onClick={() => run(commands.setFontSize(size + 1))}><Plus /></ToolButton></div>
    <div className="flex items-center gap-0.5">{tool("Bold", <Bold />, commands.toggleBold, selection?.textFormatting.bold, "Ctrl+B")}{tool("Italic", <Italic />, commands.toggleItalic, selection?.textFormatting.italic, "Ctrl+I")}{tool("Underline", <Underline />, commands.toggleUnderline, !!selection?.textFormatting.underline, "Ctrl+U")}{tool("Strikethrough", <Strikethrough />, commands.toggleStrike, selection?.textFormatting.strike)}
    <Menu label="Text colour" icon={<Baseline className="size-4" />}>{["000000", "595959", "FFFFFF", "C00000", "7030A0", "007A3D", "0066CC"].map(color => item(`#${color}`, () => run(commands.setTextColor({ rgb: color })), { color: `#${color}` }))}</Menu>
    <Menu label="Highlight" icon={<Highlighter className="size-4" />}>{["yellow", "green", "cyan", "magenta", "lightGray"].map(color => item(color, () => run(commands.setHighlight(color))))}{item("None", () => run(commands.clearHighlight))}</Menu></div>
    <div className="flex items-center gap-0.5"><ToolButton label="Link" hint="Ctrl+K" disabled={disabled} onClick={() => setDialog("link")}><Link /></ToolButton><ToolButton label="Image" disabled={disabled} onClick={() => imageInput.current?.click()}><Image /></ToolButton><ToolButton label="Table" disabled={disabled} onClick={() => setDialog("table")}><Table /></ToolButton></div>
    <Menu label="Align" icon={<AlignLeft className="size-4" />}>{[["Left", commands.alignLeft], ["Centre", commands.alignCenter], ["Right", commands.alignRight], ["Justify", commands.alignJustify]].map(([label, command]) => typeof label === "string" && typeof command === "function" ? item(label, () => run(command)) : null)}</Menu>
    <Menu label="Spacing">{[1, 1.15, 1.5, 2].map(value => item(`${value}`, () => run(commands.setLineSpacing(value * 240, "auto"))))}{[0, 6, 12, 18, 24].map(value => item(`${value} pt before`, () => run(setSpaceBefore(value * 20))))}{[0, 6, 12, 18, 24].map(value => item(`${value} pt after`, () => run(setSpaceAfter(value * 20))))}</Menu>
    <div className="flex items-center gap-0.5">{tool("Bullets", <List />, commands.toggleBulletList)}{tool("Numbering", <ListOrdered />, commands.toggleNumberedList)}{tool("Outdent", <IndentDecrease />, commands.decreaseIndent())}{tool("Indent", <IndentIncrease />, commands.increaseIndent())}{tool("Clear formatting", <RemoveFormatting />, commands.clearFormatting)}</div>
    <Menu label="Insert">{item("Page break", () => run(commands.insertPageBreak))}{item("Section break", () => run(commands.singletonManager.requireCommand("insertSectionBreak")("nextPage")))}{item("Footnote", () => { const notes = editor.current?.getDocument()?.package.footnotes ?? []; const id = Math.max(0, ...notes.map(note => note.id)) + 1; run(commands.singletonManager.requireCommand("insertFootnote")(id)); })}{item("Page number", () => { editor.current?.insertField({ instruction: "PAGE", displayText: String(editor.current?.getCurrentPage() ?? 1) }); editor.current?.focus(); })}{item("Symbol", () => setDialog("symbol"))}{item("Table of contents", () => run(commands.generateTableOfContents({ title: "Contents" })))}{item("Comment", () => setDialog("comment"))}{item("Table", () => setDialog("table"))}{item("Image", () => imageInput.current?.click())}</Menu>
    {table?.isInTable && <Menu label="Table editing">{item("Add row above", () => run(commands.addRowAbove))}{item("Add row below", () => run(commands.addRowBelow))}{item("Add column left", () => run(commands.addColumnLeft))}{item("Add column right", () => run(commands.addColumnRight))}{item("Delete row", () => run(commands.deleteRow))}{item("Delete column", () => run(commands.deleteColumn))}{item("Merge cells", () => run(commands.mergeCells))}{item("Split cell", () => run(commands.splitCell))}{item("Remove borders", () => run(commands.removeTableBorders))}{item("All borders", () => run(commands.setTableBorderPreset("all")))}{["FFFFFF", "FFF2CC", "E2F0D9", "D9E1F2"].map(color => item(`Cell #${color}`, () => run(commands.setCellFillColor(color))))}{item("Delete table", () => run(commands.deleteTable))}</Menu>}
    <Menu label="Layout">{item("Page setup", () => setDialog("page"))}</Menu>
    <Menu label={mode === "editing" ? "Editing" : mode === "suggesting" ? "Suggesting" : "Viewing"}>{item("Editing", () => setMode("editing"))}{item("Suggesting", () => setMode("suggesting"))}{item("Viewing", () => setMode("viewing"))}</Menu>
    <ToolButton label="Comments and changes" pressed={comments} onClick={() => setComments(!comments)}><MessageSquare /></ToolButton>
    <Menu label={`${zoom}%`}>{[50, 75, 100, 125, 150, 200].map(value => item(`${value}%`, () => { editor.current?.setZoom(value / 100); setZoom(value); }))}</Menu>
    <Menu label="More" icon={<MoreHorizontal className="size-4" />}>{item("Find and replace", () => editor.current?.openReplace())}{item("Word count", () => { const text = editor.current?.getEditor()?.getState()?.doc.textContent ?? ""; toast(`${text.trim().split(/\s+/).filter(Boolean).length} words`); })}{item(ruler ? "Hide ruler" : "Show ruler", () => setRuler(!ruler))}{item(outline ? "Hide outline" : "Show outline", () => setOutline(!outline))}{item("Print / Save as PDF", () => editor.current?.print())}{item("Download .docx", () => { void download(); })}</Menu>
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={event => { const file = event.target.files?.[0]; const view = editor.current?.getEditorRef()?.getActiveView(); if (file && view) void commands.insertImageFromFile(view, file, () => view.focus()); event.target.value = ""; }} />
    <Suspense fallback={null}>{dialog === "symbol" && <InsertSymbolDialog isOpen onClose={() => setDialog(null)} onInsert={text => { const engine = editor.current?.getEditor(); const view = engine?.getView(); if (view) view.dispatch(view.state.tr.insertText(text)); setDialog(null); }} />}{dialog === "comment" && <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}><DialogContent><DialogTitle>Comment</DialogTitle><textarea aria-label="Comment" className="min-h-24 rounded-lg bg-muted p-2" value={comment} onChange={event => setComment(event.target.value)} autoFocus /><Button disabled={!comment.trim()} onClick={() => { const engine = editor.current?.getEditor(); const selection = engine?.getState()?.selection; if (!engine || !selection) return; const result = engine.applyCanonicalComment({ type: "create", text: comment, author: "You", anchor: { kind: "selection", from: selection.from, to: selection.to, story: "main" } }); if (result?.status === "refused") { toast.error(result.message); return; } setComment(""); setDialog(null); engine.focus(); }}>Comment</Button></DialogContent></Dialog>}
    {dialog === "link" && <HyperlinkDialog isOpen onClose={() => setDialog(null)} selectedText={editor.current?.getSelectionText()} onSubmit={value => { run(value.displayText ? commands.insertHyperlink(value.displayText, value.href, value.tooltip) : commands.setHyperlink(value.href, value.tooltip)); setDialog(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    {dialog === "table" && <InsertTableDialog isOpen onClose={() => setDialog(null)} onInsert={value => { run(commands.insertTable(value.rows, value.columns)); setDialog(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    {dialog === "page" && <PageSetupDialog isOpen onClose={() => setDialog(null)} onApply={value => { editor.current?.getEditor()?.applyCanonicalSectionProperties(value); setDialog(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    </Suspense>
  </div></FolioUIProvider></WordFocus>;
}
