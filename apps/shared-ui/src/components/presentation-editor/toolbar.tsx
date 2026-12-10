import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand, EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { Bold, Italic, Underline, Undo2, Redo2, Plus, ChevronDown, Type, ImagePlus, Shapes, Table2, MoreHorizontal, Play, PaintBucket, Baseline, Pencil, Crop, AlignLeft, AlignCenter, AlignRight, List, ListOrdered, AlignVerticalSpaceAround, Layers, Minus, RotateCw, LayoutTemplate } from "lucide-react";
import { ToolButton } from "../ui/tool-button";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "../ui/dropdown-menu";
import { Picker, ColourPicker, TablePicker } from "../document-pickers";
import { downloadDocument, type DocumentRecord } from "@/lib/documents";
import { PresentationImageTools } from "./image-tools";
import { PresentationLink } from "./link";
import { printPresentation } from "./print";
import { TextMenuItems } from "./text-menu";
import { ShapeMenuItems, LineStyleItems } from "./shape-menu";
import { usePresentationValue } from "./state";
const historyValue = (s: EditorSnapshot) => ({ undo: s.canUndo, redo: s.canRedo, mode: s.mode });
export function PresentationHistory({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, historyValue);
  return <div className="flex items-center gap-0.5"><ToolButton label="Undo" disabled={!state.undo || state.mode === "view"} onClick={() => editor.exec({ type: "undo" })}><Undo2 /></ToolButton><ToolButton label="Redo" disabled={!state.redo || state.mode === "view"} onClick={() => editor.exec({ type: "redo" })}><Redo2 /></ToolButton></div>;
}
const zoomValue = (s: EditorSnapshot) => ({ zoom: s.zoom, fit: s.fitZoom, ready: s.status === "ready" });
export function PresentationControls({ editor, doc, flush, present, beside }: { editor: PptxEditorInstance; doc: DocumentRecord; flush: () => Promise<boolean>; present: () => void; beside: ReactNode }) {
  const state = usePresentationValue(editor, zoomValue);
  return <div className="ml-auto flex shrink-0 items-center gap-1">
    <Menu label={state.fit ? "Fit" : `${Math.round(state.zoom * 100)}%`} ariaLabel="Zoom"><DropdownMenuItem onClick={() => editor.setZoom("fit")}>Fit</DropdownMenuItem>{[50, 75, 100, 125, 150, 200].map(value => <DropdownMenuItem key={value} onClick={() => editor.setZoom(value / 100)}>{value}%</DropdownMenuItem>)}</Menu>
    <Button variant="ghost" size="sm" disabled={!state.ready} onClick={present}><Play className="size-3.5" />Present</Button>{beside}
    <Menu label="More presentation actions" icon={<MoreHorizontal />}><DropdownMenuItem onClick={async () => { if (await flush()) await downloadDocument({ id: doc.id }); }}>Download PowerPoint</DropdownMenuItem><DropdownMenuItem onClick={() => { void printPresentation(editor); }}>Print</DropdownMenuItem><DropdownMenuItem onClick={() => editor.exec({ type: "setSlideNumbers", show: !editor.snapshot().slideNumbers })}>Toggle slide numbers</DropdownMenuItem></Menu>
  </div>;
}
export function Menu({ label, ariaLabel, icon, children, disabled }: { label: string; ariaLabel?: string; icon?: ReactNode; children: ReactNode; disabled?: boolean }) {
  return <DropdownMenu><DropdownMenuTrigger disabled={disabled} render={icon ? <ToolButton label={ariaLabel ?? label} className="size-7" /> : <Button variant="ghost" size="sm" className="h-7 gap-1 px-1.5" aria-label={ariaLabel ?? label} />}>{icon ?? <>{label}<ChevronDown className="size-3" /></>}</DropdownMenuTrigger><DropdownMenuContent>{children}</DropdownMenuContent></DropdownMenu>;
}
function LayoutPreview({ editor, id }: { editor: PptxEditorInstance; id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (ref.current) editor.renderLayoutThumbnail(id, ref.current); }, [editor, id]);
  return <div className="presentation-layout-preview" ref={ref} />;
}
export function LayoutMenu({ editor, insert = false, anchor }: { editor: PptxEditorInstance; insert?: boolean; anchor?: HTMLElement | null }) {
  return <Picker anchor={anchor} label={insert ? "New slide layouts" : "Layout"} disabled={editor.snapshot().mode === "view"} icon={insert ? <ChevronDown /> : <LayoutTemplate className="size-4" />}>{close => <div className="grid max-h-80 w-96 max-w-[80vw] grid-cols-2 gap-2 overflow-auto p-1">{editor.snapshot().layouts?.map(layout => <button type="button" key={layout.id} className="presentation-layout" onClick={() => { editor.exec({ type: insert ? "addSlide" : "applyLayout", layoutId: layout.id }); close(); editor.focus(); }}><LayoutPreview editor={editor} id={layout.id} /><span>{layout.name}</span></button>)}</div>}</Picker>;
}
const chromeValue = (s: EditorSnapshot) => ({ mode: s.mode, status: s.status, selection: s.selection.kind, geometry: s.geometry?.kind, fill: s.geometry?.fill, lineColor: s.geometry?.lineColor, format: s.format, image: !!s.image, table: !!s.table });
export function PresentationToolbar({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, chromeValue);
  const disabled = state.mode === "view" || state.status !== "ready";
  const run = (command: EditorCommand) => { editor.exec(command); editor.focus(); };
  const file = useRef<HTMLInputElement>(null);
  const newSlideGroup = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const contextRef = useRef<HTMLDivElement>(null);
  const requiredWidth = useRef(0);
  useLayoutEffect(() => { setCompact(false); }, [state.geometry, state.selection, state.image, state.table, !!state.format]);
  useLayoutEffect(() => {
    const el = bar.current; if (!el) return;
    const measure = () => {
      if (!compact) {
        const children = [...el.children];
        requiredWidth.current = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0) + 16 * Math.max(0, children.length - 1) + 24;
      }
      setCompact(requiredWidth.current > el.clientWidth + 1);
    };
    measure(); const observer = new ResizeObserver(measure); observer.observe(el);
    return () => observer.disconnect();
  }, [compact, state.geometry, state.selection, state.image, state.table, !!state.format]);
  const action = (label: string, icon: ReactNode, command: EditorCommand, pressed?: boolean) => <ToolButton label={label} pressed={pressed} className="size-7" disabled={disabled || !editor.can(command).ok} onMouseDown={e => e.preventDefault()} onClick={() => run(command)}>{icon}</ToolButton>;
  const text = state.format && !state.image;
  const contextControls = <>
    {state.selection === "none" && <><ColourPicker label="Background" icon={<PaintBucket className="size-4" />} disabled={disabled} none="Use layout background" onChange={color => run({ type: "setSlideBackground", background: color ? { kind: "solid", color } : null })} /><LayoutMenu editor={editor} /></>}
    {state.image && <>{action("Crop", <Crop />, { type: "toggleCrop" })}<PresentationImageTools editor={editor} /></>}
    {state.table && <Menu label="Table actions" icon={<Table2 />} disabled={disabled}>{([{ type: "insertRow", where: "below" }, { type: "insertColumn", where: "right" }, { type: "deleteRow" }, { type: "deleteColumn" }, { type: "mergeCells" }, { type: "splitCell", rows: 1, cols: 2 }] satisfies EditorCommand[]).map((command, i) => <DropdownMenuItem key={command.type} disabled={!editor.can(command).ok} onClick={() => run(command)}>{["Add row below", "Add column right", "Delete row", "Delete column", "Merge cells", "Split cell"][i]}</DropdownMenuItem>)}</Menu>}
    {text && <><Menu label={state.format?.fontFamily ?? "Font"} ariaLabel="Font" disabled={disabled}>{editor.fontFamilies().map(family => <DropdownMenuItem key={family} onClick={() => run({ type: "setFontFamily", family })}>{family}</DropdownMenuItem>)}</Menu><Menu label={String(state.format?.fontSize ?? 18)} ariaLabel="Font size" disabled={disabled}>{[8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 48, 60, 72, 96].map(points => <DropdownMenuItem key={points} onClick={() => run({ type: "setFontSize", points })}>{points}</DropdownMenuItem>)}</Menu>{action("Bold", <Bold />, { type: "toggleBold" }, state.format?.bold)}{action("Italic", <Italic />, { type: "toggleItalic" }, state.format?.italic)}{action("Underline", <Underline />, { type: "toggleUnderline" }, state.format?.underline)}<ColourPicker label="Text colour" icon={<Baseline className="size-4" />} disabled={disabled} colour={state.format?.color?.replace("#", "")} none="Automatic" onChange={color => run({ type: "setTextColor", color })} />
    <PresentationLink editor={editor} /><Menu label="Text formatting" icon={<AlignLeft />} disabled={disabled}>{([["Left", "l", AlignLeft], ["Centre", "ctr", AlignCenter], ["Right", "r", AlignRight]] as const).map(([label, align, Icon]) => <DropdownMenuItem key={align} onClick={() => run({ type: "setAlign", align })}><Icon />{label}</DropdownMenuItem>)}<TextMenuItems editor={editor} /></Menu>{action("Bulleted list", <List />, { type: "toggleBullets" }, state.format?.bullets)}{action("Numbered list", <ListOrdered />, { type: "toggleNumbering" }, state.format?.numbering)}<Menu label="Line spacing" icon={<AlignVerticalSpaceAround />} disabled={disabled}>{[1, 1.15, 1.5, 2].map(multiple => <DropdownMenuItem key={multiple} onClick={() => run({ type: "setLineSpacing", multiple })}>{multiple}</DropdownMenuItem>)}</Menu></>}
    {state.geometry === "shape" && <><ColourPicker label="Fill colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.fill?.replace("#", "")} none="No fill" onChange={color => run({ type: "setShapeFill", color })} /><Picker label="Border" icon={<Pencil className="size-4" />} disabled={disabled}>{() => <div className="flex items-center gap-2"><ColourPicker label="Border colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.lineColor?.replace("#", "")} none="No border" onChange={color => run({ type: "setLineColor", color })} /><Menu label="Border weight" icon={<Minus />} disabled={disabled}>{[0.5, 1, 2, 3, 4, 6, 8].map(points => <DropdownMenuItem key={points} onClick={() => run({ type: "setLineWidth", points })}>{points} pt</DropdownMenuItem>)}</Menu><Menu label="Line style"><LineStyleItems editor={editor} /></Menu></div>}</Picker></>}
  </>;
  return <div ref={bar} role="toolbar" aria-label="Presentation formatting" className="presentation-toolbar">
    <div ref={newSlideGroup} className="presentation-tools-group"><Button variant="ghost" size="sm" className="h-7 gap-1 px-1.5" disabled={disabled} onClick={() => run({ type: "addSlide" })}><Plus className="size-4" />New slide</Button><LayoutMenu editor={editor} insert anchor={newSlideGroup.current} /></div>
    <div className="presentation-tools-group">{action("Text box", <Type />, { type: "insertTextBox" })}<ToolButton label="Image" className="size-7" disabled={disabled} onClick={() => file.current?.click()}><ImagePlus /></ToolButton><input ref={file} hidden type="file" accept="image/*" onChange={async e => { const image = e.target.files?.[0]; if (!image) return; const bytes = new Uint8Array(await image.arrayBuffer()); const bitmap = await createImageBitmap(image); run({ type: "insertImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height }); bitmap.close(); e.target.value = ""; }} />
    <Menu label="Shape" icon={<Shapes />} disabled={disabled}><ShapeMenuItems editor={editor} /></Menu><TablePicker disabled={disabled} icon={<Table2 className="size-4" />} insert={(rows, cols) => run({ type: "insertTable", rows, cols })} />
    <Menu label="More insert actions" icon={<MoreHorizontal />} disabled={disabled}><DropdownMenuItem onClick={() => run({ type: "insertLine", kind: "line" })}><Minus />Line</DropdownMenuItem></Menu></div>
    <div ref={contextRef} className="presentation-tools-group presentation-context-tools">{compact ? <Picker label="More formatting" disabled={disabled} icon={<MoreHorizontal />}>{() => <div className="flex max-w-80 flex-wrap items-center gap-1 p-1">{contextControls}</div>}</Picker> : contextControls}</div>
    {state.selection !== "none" && <ArrangeMenu editor={editor} compact={compact} />}
  </div>;
}
export function ArrangeMenu({ editor, compact = false }: { editor: PptxEditorInstance; compact?: boolean }) {
  const commands = [ ["Bring to front", { type: "order", move: "front" }], ["Send to back", { type: "order", move: "back" }], ["Bring forward", { type: "order", move: "forward" }], ["Send backward", { type: "order", move: "backward" }], ["Group", { type: "group" }], ["Ungroup", { type: "ungroup" }], ["Rotate 90°", { type: "rotateObjects", degrees: 90 }], ["Align left", { type: "alignObjects", align: "left" }], ["Align centre", { type: "alignObjects", align: "center" }], ["Align right", { type: "alignObjects", align: "right" }], ["Align top", { type: "alignObjects", align: "top" }], ["Align middle", { type: "alignObjects", align: "middle" }], ["Align bottom", { type: "alignObjects", align: "bottom" }], ["Distribute horizontally", { type: "distributeObjects", axis: "horizontal" }], ["Distribute vertically", { type: "distributeObjects", axis: "vertical" }], ["Flip horizontally", { type: "flipObjects", axis: "horizontal" }], ["Flip vertically", { type: "flipObjects", axis: "vertical" }]] satisfies [string, EditorCommand][];
  return <Menu label="Arrange" icon={compact ? <Layers /> : undefined}>{commands.map(([label, command]) => <DropdownMenuItem key={label} disabled={!editor.can(command).ok} onClick={() => { editor.exec(command); editor.focus(); }}>{label.startsWith("Rotate") && <RotateCw />}{label}</DropdownMenuItem>)}</Menu>;
}
