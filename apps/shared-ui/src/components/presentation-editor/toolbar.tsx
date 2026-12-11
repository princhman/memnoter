import { toast } from "sonner";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { slideThemeFonts } from "@pptx-editor.dev/core/editor";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand, EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { Bold, Italic, Underline, Undo2, Redo2, Plus, ChevronDown, Type, ImagePlus, Shapes, Table2, MoreHorizontal, Play, PaintBucket, Pencil, Crop, AlignLeft, List, ListOrdered, AlignVerticalSpaceAround, Layers, Minus, LayoutTemplate, AlignCenter, AlignHorizontalJustifyCenter, AlignHorizontalSpaceBetween, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceBetween, ArrowDown, ArrowUp, BringToFront, CaseSensitive, Download, FlipHorizontal, FlipVertical, Folder, Folders, Group, Heading, Maximize, PanelBottom, Pilcrow, Printer, RotateCcw, RotateCw, Search, Replace, SendToBack, Ungroup, ZoomIn } from "lucide-react";
import { ToolButton } from "../ui/tool-button";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";
import { Picker, ColourPicker, TablePicker } from "../document-pickers";
import { downloadDocument, type DocumentRecord } from "@/lib/documents";
import { PresentationImageTools } from "./image-tools";
import { PresentationLink } from "./link";
import { printPresentation } from "./print";
import { PresentationFooter } from "./footer";
import { PresentationBackground } from "./background";
import { CommandItems, CommandSubmenu, MenuIcon, ShortcutHint } from "./command-menu";
import { PresentationTextColour, TextAlignItems, TextSpacingItems, TextListItems, MoreTextItems } from "./text-menu";
import { ShapeMenuItems, LineStyleItems } from "./shape-menu";
import { usePresentationValue } from "./state";
import { IconTooltip } from "../ui/icon-tooltip";
import { presentationCommandHint, presentationHint } from "./shortcuts";

const historyValue = (s: EditorSnapshot) => ({ undo: s.canUndo, redo: s.canRedo, mode: s.mode });
export function PresentationHistory({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, historyValue);
  return <div className="flex items-center gap-0.5"><ToolButton label="Undo" hint={presentationHint("undo")} disabled={!state.undo || state.mode === "view"} onClick={() => editor.exec({ type: "undo" })}><Undo2 /></ToolButton><ToolButton label="Redo" hint={presentationHint("redo")} disabled={!state.redo || state.mode === "view"} onClick={() => editor.exec({ type: "redo" })}><Redo2 /></ToolButton></div>;
}
const zoomValue = (s: EditorSnapshot) => ({ zoom: s.zoom, fit: s.fitZoom, ready: s.status === "ready", mode: s.mode, sections: s.sections ?? [] });
export function PresentationControls({ editor, doc, flush, present, find, beside }: { editor: PptxEditorInstance; doc: DocumentRecord; flush: () => Promise<boolean>; present: (from: "start" | "current") => void; find: (replace: boolean) => void; beside: ReactNode }) {
  const state = usePresentationValue(editor, zoomValue);
  const [footer, setFooter] = useState(false);
  return <div className="ml-auto flex shrink-0 items-center gap-1">
    <Menu label={state.fit ? "Fit" : `${Math.round(state.zoom * 100)}%`} ariaLabel="Zoom"><DropdownMenuItem onClick={() => editor.setZoom("fit")}><MenuIcon icon={Maximize} />Fit<ShortcutHint id="fit" /></DropdownMenuItem>{[50, 75, 100, 125, 150, 200].map(value => <DropdownMenuItem key={value} onClick={() => editor.setZoom(value / 100)}><MenuIcon icon={ZoomIn} />{value}%</DropdownMenuItem>)}</Menu>
    <IconTooltip label="Present" hint={presentationHint("present")}><Button variant="ghost" size="sm" disabled={!state.ready} onClick={() => present("current")}><Play className="size-3.5" />Present</Button></IconTooltip>{beside}
    <Menu label="More presentation actions" icon={<MoreHorizontal />}>
      <DropdownMenuItem onClick={() => present("start")}><MenuIcon icon={Play} />Present from beginning<ShortcutHint id="presentStart" /></DropdownMenuItem>
      {state.sections.length > 0 && <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={Folders} />Sections</DropdownMenuSubTrigger><DropdownMenuSubContent>{state.sections.map(section => <DropdownMenuItem key={section.id} disabled={!section.slideCount} onClick={() => { editor.goToSlide(section.firstSlide); editor.focus(); }}><MenuIcon icon={Folder} />{section.name}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
      }<DropdownMenuSeparator />
      <DropdownMenuItem disabled={!state.ready} onClick={() => find(false)}><MenuIcon icon={Search} />Find in presentation<ShortcutHint id="find" /></DropdownMenuItem>
      <DropdownMenuItem disabled={!state.ready || state.mode === "view"} onClick={() => find(true)}><MenuIcon icon={Replace} />Find and replace<ShortcutHint id="replace" /></DropdownMenuItem>
      <DropdownMenuItem onClick={async () => { if (await flush()) await downloadDocument({ id: doc.id }); }}><MenuIcon icon={Download} />Download PowerPoint</DropdownMenuItem>
      <DropdownMenuItem onClick={() => { void printPresentation(editor).catch(error => toast.error(String(error instanceof Error ? error.message : error))); }}><MenuIcon icon={Printer} />Print / Save as PDF<ShortcutHint id="print" /></DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={state.mode === "view"} onClick={() => setFooter(true)}><MenuIcon icon={PanelBottom} />Slide numbers and footer</DropdownMenuItem>
    </Menu>
    {footer && <PresentationFooter editor={editor} close={() => setFooter(false)} />}
  </div>;
}
export function Menu({ label, ariaLabel, icon, children, disabled, triggerClassName, hint }: { label: string; ariaLabel?: string; icon?: ReactNode; children: ReactNode; disabled?: boolean; triggerClassName?: string; hint?: string }) {
  return <DropdownMenu><DropdownMenuTrigger disabled={disabled} render={icon ? <ToolButton label={ariaLabel ?? label} hint={hint} className={triggerClassName ?? "size-7"} /> : <Button variant="ghost" size="sm" className="h-7 gap-1 px-1.5" aria-label={ariaLabel ?? label} title={hint ? `${ariaLabel ?? label} (${hint})` : undefined} />}>{icon ?? <>{label}<ChevronDown className="size-3" /></>}</DropdownMenuTrigger><DropdownMenuContent>{children}</DropdownMenuContent></DropdownMenu>;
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
  const action = (label: string, icon: ReactNode, command: EditorCommand, pressed?: boolean) => <ToolButton label={label} hint={presentationCommandHint(command)} pressed={pressed} className="size-7" disabled={disabled || !editor.can(command).ok} onMouseDown={e => e.preventDefault()} onClick={() => run(command)}>{icon}</ToolButton>;
  const text = state.format && !state.image;
  const themeFonts = slideThemeFonts(editor.session, editor.snapshot().currentSlide);
  const fontFamilies = text ? editor.fontFamilies() : [];
  const contextControls = <>
    {state.selection === "none" && <><PresentationBackground editor={editor} disabled={disabled} /><LayoutMenu editor={editor} /></>}
    {state.image && <>{action("Crop", <Crop />, { type: "toggleCrop" })}<PresentationImageTools editor={editor} /></>}
    {text && <><Menu label={state.format?.fontFamily ?? "Font"} ariaLabel="Font" disabled={disabled}>{themeFonts.headings && <DropdownMenuItem onClick={() => run({ type: "setFontFamily", family: "+mj-lt" })}><MenuIcon icon={Heading} />Headings ({themeFonts.headings})</DropdownMenuItem>}{themeFonts.body && <DropdownMenuItem onClick={() => run({ type: "setFontFamily", family: "+mn-lt" })}><MenuIcon icon={Pilcrow} />Body ({themeFonts.body})</DropdownMenuItem>}{(themeFonts.headings || themeFonts.body) && fontFamilies.length > 0 && <DropdownMenuSeparator />}{fontFamilies.map(family => <DropdownMenuItem key={family} onClick={() => run({ type: "setFontFamily", family })}><MenuIcon icon={Type} />{family}</DropdownMenuItem>)}</Menu><Menu label={String(state.format?.fontSize ?? 18)} ariaLabel="Font size" hint={[presentationHint("shrinkFont"), presentationHint("growFont")].join(" / ")} disabled={disabled}>{[8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 48, 60, 72, 96].map(points => <DropdownMenuItem key={points} onClick={() => run({ type: "setFontSize", points })}><MenuIcon icon={CaseSensitive} />{points}</DropdownMenuItem>)}</Menu>{action("Bold", <Bold />, { type: "toggleBold" }, state.format?.bold)}{action("Italic", <Italic />, { type: "toggleItalic" }, state.format?.italic)}{action("Underline", <Underline />, { type: "toggleUnderline" }, state.format?.underline)}<PresentationTextColour editor={editor} disabled={disabled} colour={state.format?.color?.replace("#", "")} />
    <PresentationLink editor={editor} /><Menu label="Align" icon={<AlignLeft />} disabled={disabled}><TextAlignItems editor={editor} /></Menu><Menu label="Spacing" icon={<AlignVerticalSpaceAround />} disabled={disabled}><TextSpacingItems editor={editor} /></Menu><span className="flex items-center">{action("Bulleted list", <List />, { type: "toggleBullets" }, state.format?.bullets)}<Menu triggerClassName="h-7 w-4" label="Bulleted list options" icon={<ChevronDown className="size-3" />} disabled={disabled}><TextListItems editor={editor} /></Menu></span><span className="flex items-center">{action("Numbered list", <ListOrdered />, { type: "toggleNumbering" }, state.format?.numbering)}<Menu triggerClassName="h-7 w-4" label="Numbered list options" icon={<ChevronDown className="size-3" />} disabled={disabled}><TextListItems editor={editor} numbered /></Menu></span><Menu label="More text options" icon={<MoreHorizontal />} disabled={disabled}><MoreTextItems editor={editor} /></Menu></>}
    {(state.geometry === "shape" || state.geometry === "connector") && <><ColourPicker label="Fill colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.fill?.replace("#", "")} none="No fill" onChange={color => run({ type: "setShapeFill", color })} /><Picker label="Border" icon={<Pencil className="size-4" />} disabled={disabled}>{() => <div className="flex items-center gap-2"><ColourPicker label="Border colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.lineColor?.replace("#", "")} none="No border" onChange={color => run({ type: "setLineColor", color })} /><Menu label="Border weight" icon={<Minus />} disabled={disabled}>{[0.5, 1, 2, 3, 4, 6, 8].map(points => <DropdownMenuItem key={points} onClick={() => run({ type: "setLineWidth", points })}><MenuIcon icon={Minus} />{points} pt</DropdownMenuItem>)}</Menu><Menu label="Line style"><LineStyleItems editor={editor} /></Menu></div>}</Picker></>}
  </>;
  return <div ref={bar} role="toolbar" aria-label="Presentation formatting" className="presentation-toolbar">
    <div ref={newSlideGroup} className="presentation-tools-group"><IconTooltip label="New slide" hint={presentationHint("newSlide")}><Button variant="ghost" size="sm" className="h-7 gap-1 px-1.5" disabled={disabled} onClick={() => run({ type: "addSlide" })}><Plus className="size-4" />New slide</Button></IconTooltip><LayoutMenu editor={editor} insert anchor={newSlideGroup.current} /></div>
    <div className="presentation-tools-group" data-presentation-insert>{action("Text box", <Type />, { type: "insertTextBox" })}<ToolButton label="Image" hint={presentationHint("image")} className="size-7" disabled={disabled} onClick={() => file.current?.click()}><ImagePlus /></ToolButton><input ref={file} hidden type="file" accept="image/*" onChange={async e => { const image = e.target.files?.[0]; if (!image) return; const bytes = new Uint8Array(await image.arrayBuffer()); const bitmap = await createImageBitmap(image); run({ type: "insertImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height }); bitmap.close(); e.target.value = ""; }} />
    <Menu label="Shape" icon={<Shapes />} hint={presentationHint("shape")} disabled={disabled}><ShapeMenuItems /></Menu><span title={presentationHint("table")}><TablePicker disabled={disabled} icon={<Table2 className="size-4" />} insert={(rows, cols) => run({ type: "insertTable", rows, cols })} /></span>
    </div>
    <div ref={contextRef} className="presentation-tools-group presentation-context-tools">{compact ? <Picker label="More formatting" disabled={disabled} icon={<MoreHorizontal />}>{() => <div className="flex max-w-80 flex-wrap items-center gap-1 p-1">{contextControls}</div>}</Picker> : contextControls}</div>
    {state.selection !== "none" && <ArrangeMenu editor={editor} compact={compact} />}
  </div>;
}
export function ArrangeMenu({ editor, compact = false }: { editor: PptxEditorInstance; compact?: boolean }) {
  return <Menu label="Arrange" icon={compact ? <Layers /> : undefined}>
    <CommandSubmenu editor={editor} label="Order" icon={Layers} actions={[["Bring to front", BringToFront, { type: "order", move: "front" }], ["Send to back", SendToBack, { type: "order", move: "back" }], ["Bring forward", ArrowUp, { type: "order", move: "forward" }], ["Send backward", ArrowDown, { type: "order", move: "backward" }]]} />
    <CommandItems editor={editor} actions={[["Group", Group, { type: "group" }], ["Ungroup", Ungroup, { type: "ungroup" }]]} />
    <DropdownMenuSeparator />
    <CommandSubmenu editor={editor} label="Align" icon={AlignHorizontalJustifyCenter} actions={[["Left", AlignLeft, { type: "alignObjects", align: "left" }], ["Centre", AlignCenter, { type: "alignObjects", align: "center" }], ["Right", AlignRight, { type: "alignObjects", align: "right" }], ["Top", AlignVerticalJustifyStart, { type: "alignObjects", align: "top" }], ["Middle", AlignVerticalJustifyCenter, { type: "alignObjects", align: "middle" }], ["Bottom", AlignVerticalJustifyEnd, { type: "alignObjects", align: "bottom" }]]} />
    <CommandSubmenu editor={editor} label="Distribute" icon={AlignHorizontalSpaceBetween} actions={[["Horizontally", AlignHorizontalSpaceBetween, { type: "distributeObjects", axis: "horizontal" }], ["Vertically", AlignVerticalSpaceBetween, { type: "distributeObjects", axis: "vertical" }]]} />
    <CommandSubmenu editor={editor} label="Rotate and flip" icon={RotateCw} actions={[["Rotate right 90°", RotateCw, { type: "rotateObjects", degrees: 90 }], ["Rotate left 90°", RotateCcw, { type: "rotateObjects", degrees: -90 }], ["Rotate 180°", RotateCw, { type: "rotateObjects", degrees: 180 }], ["Flip horizontally", FlipHorizontal, { type: "flipObjects", axis: "horizontal" }], ["Flip vertically", FlipVertical, { type: "flipObjects", axis: "vertical" }]]} />
  </Menu>;
}
