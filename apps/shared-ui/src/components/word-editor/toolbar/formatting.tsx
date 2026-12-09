import { Suspense, useRef, useState, useEffect, type ReactNode } from "react";
import { FolioUIProvider } from "@stll/folio-react";
import { HyperlinkDialog, PageSetupDialog, InsertSymbolDialog, ImagePropertiesDialog } from "@stll/folio-react/dialogs";
import { setSpaceBefore, setSpaceAfter } from "@stll/folio-core/prosemirror/commands/paragraph";
import { executeEditorCommand } from "@stll/folio-core/prosemirror/executeEditorCommand";
import * as commands from "@stll/folio-core/prosemirror";
import type { Command } from "@tiptap/pm/state";
import { Undo2, Redo2, Bold, Italic, Underline, Strikethrough, Link, Image, Table, AlignLeft, AlignCenter, AlignRight, AlignJustify, List, ListOrdered, IndentDecrease, IndentIncrease, RemoveFormatting, Minus, Plus, Highlighter, Baseline, Subscript, Superscript, AlignVerticalSpaceAround } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { expectImageAttrs } from "@stll/folio-core/prosemirror/attrs";
import { applyImageProperties, applyImageWrapType } from "@stll/folio-core/prosemirror/commands/image";
import { folioComponents } from "../folio-components";
import { toast } from "sonner";
import { formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { Menu, MenuItem, WordFocus, type WordControlsProps } from "./shared";
import { ColourPicker, TablePicker } from "./pickers";
import { StyleFontControls } from "./style-font";

export function WordToolbar(props: WordControlsProps) {
  const { editor, selection, mode, disabled, ruler, setRuler, onComment } = props;
  const [dialog, setDialog] = useState<"link" | "page" | "comment" | "symbol" | "image" | null>(null);
  const [comment, setComment] = useState("");
  const imageInput = useRef<HTMLInputElement>(null);
  const readonly = disabled || mode === "viewing";
  const run = (command: Command) => {
    if (readonly) return;
    const engine = editor.current?.getEditor();
    const view = editor.current?.getEditorRef()?.getActiveView();
    if (engine && view) { executeEditorCommand(view, command); view.focus(); }
  };
  const state = editor.current?.getEditor()?.getState();
  const image = state?.selection.$from.nodeAfter?.type.name === "image" ? { pos: state.selection.from, node: state.selection.$from.nodeAfter } : null;
  const imageTarget = useRef<typeof image>(null);
  const dialogImage = imageTarget.current;
  const imageAttrs = dialogImage ? expectImageAttrs(dialogImage.node) : null;
  const table = state ? commands.getTableContext(state) : null;
  const size = (selection?.textFormatting.fontSize ?? 24) / 2;
  const model = editor.current?.getEditor()?.getDocument();
  const sectionIndex = editor.current?.getEditor()?.getLayout()?.pages[(editor.current?.getCurrentPage() ?? 1) - 1]?.sectionIndex ?? 0;
  const section = model?.package.document.sections?.[sectionIndex]?.properties ?? model?.package.document.finalSectionProperties;
  const item = (label: string, action: () => void, style?: React.CSSProperties) => <MenuItem key={label} label={label} action={action} style={style} disabled={readonly} />;
  const tool = (label: string, icon: ReactNode, command: Command, active?: boolean, hint?: string) => <ToolButton key={label} label={label} hint={hint ? formatKeys(hint.replace(/Ctrl\+/g, "Mod-").replace(/\+/g, "-")) : undefined} className="size-7 shrink-0" pressed={active} disabled={disabled || mode === "viewing"} onClick={() => run(command)}>{icon}</ToolButton>;

  useEffect(() => {
    const shortcuts: [string, () => void][] = [
      ["Mod-b", () => run(commands.toggleBold)], ["Mod-i", () => run(commands.toggleItalic)], ["Mod-u", () => run(commands.toggleUnderline)],
      ["Mod-k", () => setDialog("link")], ["Mod-Shift-7", () => run(commands.toggleNumberedList)], ["Mod-Shift-8", () => run(commands.toggleBulletList)],
      ["Mod-l", () => run(commands.alignLeft)], ["Mod-e", () => run(commands.alignCenter)], ["Mod-r", () => run(commands.alignRight)], ["Mod-j", () => run(commands.alignJustify)],
      ["Mod-]", () => run(commands.increaseIndent())], ["Mod-[", () => run(commands.decreaseIndent())], ["Mod-Enter", () => run(commands.insertPageBreak)],
      ["Mod-Alt-m", onComment], ["Mod-f", () => editor.current?.openFind()], ["Mod-h", () => editor.current?.openReplace()], ["Mod-\\", () => run(commands.clearFormatting)],
      ...Array.from({ length: 7 }, (_, level): [string, () => void] => [`Mod-Alt-${level}`, () => run(commands.applyStyle(level ? `Heading${level}` : "Normal"))]),
    ];
    const keydown = (event: KeyboardEvent) => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target) || event.isComposing) return;
      const match = shortcuts.find(([key]) => matchesShortcut(event, key));
      if (!match) return;
      event.preventDefault(); event.stopPropagation();
      if (!readonly || match[0] === "Mod-f" || match[0] === "Mod-h") match[1]();
    };
    document.addEventListener("keydown", keydown, true);
    return () => document.removeEventListener("keydown", keydown, true);
  });
  const alignment = selection?.paragraphFormatting.alignment;
  const AlignmentIcon = alignment === "center" ? AlignCenter : alignment === "right" || alignment === "end" ? AlignRight : alignment === "both" ? AlignJustify : AlignLeft;
  return <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}><FolioUIProvider components={folioComponents}>
  <div className="relative shrink-0 min-w-0">
  <div role="toolbar" aria-label="Word formatting" className="word-formatting-toolbar flex flex-nowrap items-center bg-background px-2 py-1" style={{ overflowX: "auto", gap: 10, scrollbarWidth: "none", maskImage: "linear-gradient(to right, black calc(100% - 12px), transparent)" }} onMouseDown={event => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
    <div className="flex shrink-0 items-center gap-0.5"><ToolButton className="size-7" label="Undo" hint={formatKeys("Mod-z")} disabled={readonly} onClick={() => { editor.current?.undo(); editor.current?.focus(); }}><Undo2 /></ToolButton><ToolButton className="size-7" label="Redo" hint={formatKeys("Mod-Shift-z")} disabled={readonly} onClick={() => { editor.current?.redo(); editor.current?.focus(); }}><Redo2 /></ToolButton></div>
    <StyleFontControls editor={editor} selection={selection} disabled={readonly} run={run} />
    <div className="flex shrink-0 items-center gap-0.5"><ToolButton className="size-7" label="Decrease font size" disabled={readonly} onClick={() => run(commands.setFontSize(Math.max(1, size - 1)))}><Minus /></ToolButton><input key={size} aria-label="Font size" className="h-7 w-9 rounded bg-muted/50 text-center text-xs outline-none focus:bg-muted" type="number" min={1} max={400} defaultValue={size} disabled={readonly} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} onBlur={event => { const value = Number(event.currentTarget.value); if (value >= 1 && value <= 400 && value !== size) run(commands.setFontSize(value)); }} /><ToolButton className="size-7" label="Increase font size" disabled={readonly} onClick={() => run(commands.setFontSize(Math.min(400, size + 1)))}><Plus /></ToolButton></div>
    <div className="flex shrink-0 items-center gap-0.5">{tool("Bold", <Bold />, commands.toggleBold, selection?.textFormatting.bold, "Ctrl+B")}{tool("Italic", <Italic />, commands.toggleItalic, selection?.textFormatting.italic, "Ctrl+I")}{tool("Underline", <Underline />, commands.toggleUnderline, !!selection?.textFormatting.underline, "Ctrl+U")}{tool("Strikethrough", <Strikethrough />, commands.toggleStrike, selection?.textFormatting.strike)}
    <ColourPicker label="Text colour" icon={<Baseline className="size-4" />} colour={selection?.textFormatting.color?.rgb} disabled={readonly} none="Automatic" onChange={value => run(value ? commands.setTextColor({ rgb: value }) : commands.clearTextColor)} />
    <ColourPicker label="Highlight" icon={<Highlighter className="size-4" />} colour={selection?.textFormatting.highlight?.replace(/^#/, "")} disabled={readonly} none="None" onChange={value => run(value ? commands.setHighlight(value) : commands.clearHighlight)} /></div>
    <div className="flex shrink-0 items-center gap-0.5"><ToolButton className="size-7" label="Link" hint={formatKeys("Mod-k")} disabled={readonly} onClick={() => setDialog("link")}><Link /></ToolButton><ToolButton className="size-7" label="Image" disabled={readonly} onClick={() => imageInput.current?.click()}><Image /></ToolButton><TablePicker disabled={readonly} icon={<Table className="size-4" />} insert={(rows, columns) => run(commands.insertTable(rows, columns))} /></div>
    <div className="flex shrink-0 items-center gap-0.5"><Menu label="Alignment" disabled={readonly} icon={<AlignmentIcon className="size-4" />}>{[["Left", "left", commands.alignLeft], ["Centre", "center", commands.alignCenter], ["Right", "right", commands.alignRight], ["Justify", "both", commands.alignJustify]].map(([label, value, command]) => typeof label === "string" && typeof command === "function" ? <MenuItem key={label} label={label} action={() => run(command)} checked={alignment === value || (!alignment && value === "left")} /> : null)}</Menu>
    <Menu label="Line spacing" disabled={readonly} icon={<AlignVerticalSpaceAround className="size-4" />}><p className="px-1.5 py-1 text-xs text-muted-foreground">Line spacing</p>{[1, 1.15, 1.5, 2].map(value => <MenuItem key={value} label={`${value}`} action={() => run(commands.setLineSpacing(value * 240, "auto"))} checked={(selection?.paragraphFormatting.lineSpacing ?? 240) === value * 240} />)}<label className="flex items-center gap-2 p-1.5 text-sm">Custom<input aria-label="Custom line spacing" type="number" className="w-16 rounded bg-muted p-1" min="0.5" max="10" step="0.05" defaultValue={(selection?.paragraphFormatting.lineSpacing ?? 240) / 240} onKeyDown={event => { if (event.key === "Enter") { const value = Number(event.currentTarget.value); if (value >= 0.5 && value <= 10) run(commands.setLineSpacing(value * 240, "auto")); } }} /></label><p className="px-1.5 py-1 text-xs text-muted-foreground">Paragraph spacing</p><MenuItem label="Space before paragraph" checked={!!selection?.paragraphFormatting.spaceBefore} action={() => run(setSpaceBefore(selection?.paragraphFormatting.spaceBefore ? 0 : 120))} /><MenuItem label="Space after paragraph" checked={!!selection?.paragraphFormatting.spaceAfter} action={() => run(setSpaceAfter(selection?.paragraphFormatting.spaceAfter ? 0 : 120))} /></Menu>
    {tool("Bullets", <List />, commands.toggleBulletList, selection?.listState.type === "bullet", "Ctrl+Shift+8")}{tool("Numbering", <ListOrdered />, commands.toggleNumberedList, selection?.listState.type === "numbered", "Ctrl+Shift+7")}{tool("Outdent", <IndentDecrease />, commands.decreaseIndent(), undefined, "Ctrl+[")}{tool("Indent", <IndentIncrease />, commands.increaseIndent(), undefined, "Ctrl+]")}</div>
    {tool("Clear formatting", <RemoveFormatting />, commands.clearFormatting, undefined, "Ctrl+\\")}
    <Menu label="Insert" disabled={readonly}>{item("Page break", () => run(commands.insertPageBreak))}{item("Section break (next page)", () => run(commands.singletonManager.requireCommand("insertSectionBreak")("nextPage")))}{item("Section break (continuous)", () => run(commands.singletonManager.requireCommand("insertSectionBreak")("continuous")))}{item("Footnote", () => { const notes = editor.current?.getEditor()?.getDocument()?.package.footnotes ?? []; run(commands.singletonManager.requireCommand("insertFootnote")(Math.max(0, ...notes.map(note => note.id)) + 1)); })}{item("Endnote", () => { const notes = editor.current?.getEditor()?.getDocument()?.package.endnotes ?? []; run(commands.singletonManager.requireCommand("insertEndnote")(Math.max(0, ...notes.map(note => note.id)) + 1)); })}{item("Page number", () => { editor.current?.insertField({ instruction: "PAGE", displayText: String(editor.current?.getCurrentPage() ?? 1) }); editor.current?.focus(); })}{item("Symbol", () => setDialog("symbol"))}{item("Table of contents", () => run(commands.generateTableOfContents({ title: "Contents" })))}{item("Header", () => editor.current?.editHeaderFooter("header", editor.current?.getCurrentPage()))}{item("Footer", () => editor.current?.editHeaderFooter("footer", editor.current?.getCurrentPage()))}{item("Comment", onComment)}{item("Date", () => { editor.current?.insertField({ instruction: 'DATE \\@ "dd MMMM yyyy"', displayText: new Intl.DateTimeFormat(undefined, { dateStyle: "long" }).format(new Date()) }); editor.current?.focus(); })}{tool("Subscript", <Subscript />, commands.toggleSubscript, selection?.textFormatting.vertAlign === "subscript")}{tool("Superscript", <Superscript />, commands.toggleSuperscript, selection?.textFormatting.vertAlign === "superscript")}</Menu>
    <Menu label="Layout" disabled={readonly}>{item("Page setup", () => setDialog("page"))}{item("Portrait", () => editor.current?.getEditor()?.applyCanonicalSectionProperties({ pageWidth: 11906, pageHeight: 16838, orientation: "portrait" }))}{item("Landscape", () => editor.current?.getEditor()?.applyCanonicalSectionProperties({ pageWidth: 16838, pageHeight: 11906, orientation: "landscape" }))}{[["A4",11906,16838],["Letter",12240,15840],["Legal",12240,20160]].map(([name,width,height]) => typeof name === "string" && typeof width === "number" && typeof height === "number" ? item(name, () => editor.current?.getEditor()?.applyCanonicalSectionProperties({ pageWidth: width, pageHeight: height })) : null)}{[["Normal",1440],["Narrow",720],["Wide",2880]].map(([name, margin]) => typeof name === "string" && typeof margin === "number" ? item(`${name} margins`, () => editor.current?.getEditor()?.applyCanonicalSectionProperties({ marginTop: margin, marginBottom: margin, marginLeft: margin, marginRight: margin })) : null)}{[1,2,3].map(count => item(`${count} column${count === 1 ? "" : "s"}`, () => editor.current?.getEditor()?.applyCanonicalSectionProperties({ columns: Array.from({ length: count }, () => ({ space: 720 })) })))}{item(ruler ? "Hide ruler" : "Show ruler", () => setRuler(!ruler))}</Menu>
  </div>
  <div className="absolute left-2 top-full z-20 flex items-center gap-1 rounded-lg bg-background shadow-md" onMouseDown={event => event.preventDefault()}>
    {table?.isInTable && <Menu label="Table editing" disabled={readonly}>{item("Add row above", () => run(commands.singletonManager.requireCommand("addRowAbove")()))}{item("Add row below", () => run(commands.singletonManager.requireCommand("addRowBelow")()))}{item("Add column left", () => run(commands.singletonManager.requireCommand("addColumnLeft")()))}{item("Add column right", () => run(commands.singletonManager.requireCommand("addColumnRight")()))}{item("Delete row", () => run(commands.singletonManager.requireCommand("deleteRow")()))}{item("Delete column", () => run(commands.singletonManager.requireCommand("deleteColumn")()))}{table.hasMultiCellSelection && item("Merge cells", () => run(commands.singletonManager.requireCommand("mergeCells")()))}{table.canSplitCell && item("Split cell", () => run(commands.singletonManager.requireCommand("splitCell")()))}{item("Remove borders", () => run(commands.singletonManager.requireCommand("removeTableBorders")()))}{item("All borders", () => run(commands.setTableBorderPreset("all")))}{["FFFFFF", "FFF2CC", "E2F0D9", "D9E1F2"].map(color => item(`Cell #${color}`, () => run(commands.setCellFillColor(color))))}{item("Distribute columns", () => run(commands.distributeColumns()))}{item("Repeat header row", () => run(commands.toggleHeaderRow()))}{item("Fit columns to content", () => run(commands.autoFitContents()))}{item("Delete table", () => run(commands.singletonManager.requireCommand("deleteTable")()))}</Menu>}
    {image && <Menu label="Image options" disabled={readonly}>{item("Alt text and borders", () => { imageTarget.current = image; setDialog("image"); })}{[{ label: "In line", value: "inline" }, { label: "Wrap text", value: "square" }, { label: "Top and bottom", value: "topAndBottom" }, { label: "Behind text", value: "behind" }, { label: "In front of text", value: "inFront" }].map(wrap => item(wrap.label, () => { const view = editor.current?.getEditorRef()?.getActiveView(); if (view) applyImageWrapType(view, image.pos, wrap.value); }))}</Menu>}

    {selection?.listState.type === "numbered" && <Menu label="Numbering options" disabled={readonly}>{item("Restart numbering", () => run(commands.restartNumbering))}{item("Continue numbering", () => run(commands.continueNumbering))}{item("Increase list level", () => run(commands.increaseListLevel))}{item("Decrease list level", () => run(commands.decreaseListLevel))}</Menu>}
  </div>
    <input ref={imageInput} hidden type="file" accept="image/*" onChange={event => { const file = event.target.files?.[0]; const view = editor.current?.getEditorRef()?.getActiveView(); if (file && view) {
      const reader = new FileReader(); reader.onload = () => {
        if (typeof reader.result !== "string") return;
        const image = new window.Image(); image.onload = () => { const width = Math.min(624, image.naturalWidth); const height = image.naturalHeight * width / image.naturalWidth; view.pasteHTML(`<img src="${image.src}" width="${width}" height="${height}" />`); view.focus(); }; image.src = reader.result;
      }; reader.readAsDataURL(file);
    } event.target.value = ""; }} />
    <Suspense fallback={null}>{dialog === "image" && dialogImage && <ImagePropertiesDialog currentData={{ alt: imageAttrs?.alt ?? undefined, borderWidth: imageAttrs?.borderWidth ?? undefined, borderColor: imageAttrs?.borderColor ?? undefined, borderStyle: imageAttrs?.borderStyle ?? undefined }} isOpen onClose={() => setDialog(null)} onApply={data => { const view = editor.current?.getEditorRef()?.getActiveView(); if (view) applyImageProperties(view, dialogImage.pos, data); setDialog(null); }} />}{dialog === "symbol" && <InsertSymbolDialog isOpen onClose={() => setDialog(null)} onInsert={text => { const engine = editor.current?.getEditor(); const view = engine?.getView(); if (view && engine) engine.replaceCanonicalStoryText({ view, story: "main", intent: { from: view.state.selection.from, to: view.state.selection.to, text } }); setDialog(null); }} />}{dialog === "comment" && <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}><DialogContent><DialogTitle>Comment</DialogTitle><textarea aria-label="Comment" className="min-h-24 rounded-lg bg-muted p-2" value={comment} onChange={event => setComment(event.target.value)} autoFocus /><Button disabled={!comment.trim()} onClick={() => { const engine = editor.current?.getEditor(); const selection = engine?.getState()?.selection; if (!engine || !selection) return; const result = engine.applyCanonicalComment({ type: "create", text: comment, author: "You", anchor: { kind: "selection", from: selection.from, to: selection.to, story: "main" } }); if (result?.status === "refused") { toast.error(result.message); return; } setComment(""); setDialog(null); engine.focus(); }}>Comment</Button></DialogContent></Dialog>}
    {dialog === "link" && <HyperlinkDialog isOpen onClose={() => setDialog(null)} selectedText={editor.current?.getSelectionText()} onSubmit={value => { run(value.displayText ? commands.insertHyperlink(value.displayText, value.href, value.tooltip) : commands.setHyperlink(value.href, value.tooltip)); setDialog(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    {dialog === "page" && <PageSetupDialog currentProps={section} isOpen onClose={() => setDialog(null)} onApply={value => { editor.current?.getEditor()?.applyCanonicalSectionProperties(value); setDialog(null); requestAnimationFrame(() => editor.current?.focus()); }} />}
    </Suspense>
</div></FolioUIProvider></WordFocus>;
}
