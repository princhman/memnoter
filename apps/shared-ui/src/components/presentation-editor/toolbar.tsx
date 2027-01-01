import { DocumentZoom } from "../document-zoom";
import { toast } from "sonner";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { slideThemeFonts } from "@pptx-editor.dev/core/editor";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand, EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import { Bold, Italic, Underline, Scan, Plus, ChevronDown, Type, ImagePlus, Shapes, Table2, MoreHorizontal, Play, PaintBucket, Pencil, Crop, AlignLeft, List, ListOrdered, AlignVerticalSpaceAround, Layers, Minus, LayoutTemplate, AlignCenter, AlignHorizontalJustifyCenter, AlignHorizontalSpaceBetween, AlignRight, AlignVerticalJustifyCenter, AlignVerticalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalSpaceBetween, ArrowDown, ArrowUp, BringToFront, CopyPlus, Trash2, Clipboard, CaseSensitive, Download, FlipHorizontal, FlipVertical, Folder, FolderOpen, Folders, Group, Heading, Maximize, PanelBottom, Pilcrow, Printer, RotateCcw, RotateCw, Search, Replace, SendToBack, Ungroup, ZoomIn } from "lucide-react";
import { HistoryButtons } from "../undo-redo";
import { ToolButton } from "../ui/tool-button";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";
import { Picker, ColourPicker, TablePicker } from "../document-pickers";
import { IS_IOS } from "@/lib/platform";
import { postNativeEvent } from "@/lib/backend";
import { presentationClipboard } from "./clipboard";
import { canRevealDocument, revealDocumentLabel, revealOrDownloadDocument } from "@/lib/documents";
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
import { presentationCommandHint, presentationHint, stepPresentationZoom } from "./shortcuts";

const historyValue = (s: EditorSnapshot) => ({ undo: s.canUndo, redo: s.canRedo, mode: s.mode });
export function PresentationHistory({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, historyValue);
  return <HistoryButtons canUndo={state.undo && state.mode !== "view"} canRedo={state.redo && state.mode !== "view"}
    onUndo={() => { editor.exec({ type: "undo" }); editor.focus(); }}
    onRedo={() => { editor.exec({ type: "redo" }); editor.focus(); }} />;
}
const zoomValue = (s: EditorSnapshot) => ({ zoom: s.zoom, fit: s.fitZoom, ready: s.status === "ready", currentSlide: s.currentSlide, hasHidden: s.slides.some(slide => slide.hidden), mode: s.mode, sections: s.sections ?? [] });
export function PresentationControls({ editor, flushForDownload, present, find, beside }: { editor: PptxEditorInstance; flushForDownload: () => Promise<string>; present: (from: "start" | "current") => void; find: (replace: boolean) => void; beside: ReactNode }) {
  const state = usePresentationValue(editor, zoomValue);
  const print = (includeHidden = false) => {
    void printPresentation(editor, { includeHidden }).catch(error => toast.error(error instanceof Error ? error.message : String(error)));
  };
  const download = async () => {
    try { await revealOrDownloadDocument(flushForDownload); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Could not open the presentation's file"); }
  };
  const [footer, setFooter] = useState(false);
  // The iPad app draws these controls in its own bar and hides this row.
  useEffect(() => {
    if (!IS_IOS) return;
    postNativeEvent("presentationState", {
      ready: state.ready, editable: state.mode !== "view", percent: Math.round(state.zoom * 100), fit: state.fit, hasHidden: state.hasHidden,
      sections: state.sections.map(section => ({ name: section.name, slide: section.firstSlide, empty: !section.slideCount,
        current: state.currentSlide >= section.firstSlide && state.currentSlide < section.firstSlide + section.slideCount })),
    });
  }, [state]);
  useEffect(() => IS_IOS ? () => postNativeEvent("presentationState", null) : undefined, [editor]);
  const nativeAction = useRef<(action: string, value: number | null) => void>(null!);
  nativeAction.current = (action, value) => {
    if (action === "zoom-out") stepPresentationZoom(editor, -1);
    else if (action === "zoom-in") stepPresentationZoom(editor, 1);
    else if (action === "zoom-fit") editor.setZoom("fit");
    else if (action === "zoom" && value) editor.setZoom(value / 100);
    else if (action === "present") present("current");
    else if (action === "present-start") present("start");
    else if (action === "section" && value !== null) { editor.goToSlide(value); editor.focus(); }
    else if (action === "find") find(false);
    else if (action === "replace") find(true);
    else if (action === "download") void download();
    else if (action === "print") print();
    else if (action === "print-hidden") print(true);
    else if (action === "footer") setFooter(true);
  };
  useEffect(() => {
    if (!IS_IOS) return;
    const run = (event: Event) => {
      const { action, value } = (event as CustomEvent<{ action: string; value: number | null }>).detail;
      nativeAction.current(action, value);
    };
    window.addEventListener("presentation-action", run);
    return () => window.removeEventListener("presentation-action", run);
  }, []);
  return <div data-presentation-ios={IS_IOS || undefined} className="presentation-controls ml-auto flex shrink-0 items-center gap-1">
    <Menu label={`${Math.round(state.zoom * 100)}%`} ariaLabel="Zoom" disabled={!state.ready}>
      <DocumentZoom inMenu percent={Math.round(state.zoom * 100)} canDecrease={state.zoom > .1} canIncrease={state.zoom < 4}
        outHint={presentationHint("zoomOut")} inHint={presentationHint("zoomIn")}
        decrease={() => stepPresentationZoom(editor, -1)} increase={() => stepPresentationZoom(editor, 1)} />
      <DropdownMenuItem className={state.fit ? "bg-accent text-accent-foreground" : undefined} onClick={() => editor.setZoom("fit")}><MenuIcon icon={Maximize} />Fit slide<ShortcutHint id="fit" /></DropdownMenuItem>
      <DropdownMenuItem className={!state.fit && state.zoom === 1 ? "bg-accent text-accent-foreground" : undefined} onClick={() => editor.setZoom(1)}><MenuIcon icon={Scan} />Actual size<ShortcutHint id="actualSize" /></DropdownMenuItem>
      <DropdownMenuSeparator />
      {[50, 75, 125, 150, 200].map(value => <DropdownMenuItem key={value} className={!state.fit && state.zoom === value / 100 ? "bg-accent text-accent-foreground" : undefined} onClick={() => editor.setZoom(value / 100)}><MenuIcon icon={ZoomIn} />{value}%</DropdownMenuItem>)}
    </Menu>
    <IconTooltip label="Present" hint={presentationHint("present")}><Button variant="ghost" size="sm" aria-label="Present" disabled={!state.ready} onClick={() => present("current")}><Play className="size-3.5" /><span className="presentation-present-label">Present</span></Button></IconTooltip>{beside}
    <Menu label="More presentation actions" icon={<MoreHorizontal />}>
      <DropdownMenuItem disabled={!state.ready} onClick={() => present("start")}><MenuIcon icon={Play} />Present from beginning<ShortcutHint id="presentStart" /></DropdownMenuItem>
      {state.sections.length > 0 && <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={Folders} />Sections</DropdownMenuSubTrigger><DropdownMenuSubContent>{state.sections.map(section => <DropdownMenuItem key={section.id} className={state.currentSlide >= section.firstSlide && state.currentSlide < section.firstSlide + section.slideCount ? "bg-accent text-accent-foreground" : undefined} disabled={!section.slideCount} onClick={() => { editor.goToSlide(section.firstSlide); editor.focus(); }}><MenuIcon icon={Folder} /><span className="truncate" title={section.name}>{section.name}</span></DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub>
      }<DropdownMenuSeparator />
      <DropdownMenuItem disabled={!state.ready} onClick={() => find(false)}><MenuIcon icon={Search} />Find in presentation<ShortcutHint id="find" /></DropdownMenuItem>
      <DropdownMenuItem disabled={!state.ready || state.mode === "view"} onClick={() => find(true)}><MenuIcon icon={Replace} />Find and replace<ShortcutHint id="replace" /></DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={!state.ready} onClick={download}><MenuIcon icon={canRevealDocument() ? FolderOpen : Download} />{canRevealDocument() ? revealDocumentLabel : "Download .pptx"}</DropdownMenuItem>
      <DropdownMenuItem disabled={!state.ready} onClick={() => print()}><MenuIcon icon={Printer} />Print / Save as PDF<ShortcutHint id="print" /></DropdownMenuItem>
      {state.hasHidden && <DropdownMenuItem onClick={() => print(true)}><MenuIcon icon={Printer} />Print including hidden slides</DropdownMenuItem>}
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={state.mode === "view"} onClick={() => setFooter(true)}><MenuIcon icon={PanelBottom} />Slide numbers and footer</DropdownMenuItem>
    </Menu>
    {footer && <PresentationFooter editor={editor} close={() => setFooter(false)} />}
  </div>;
}
export function Menu({ label, ariaLabel, icon, children, disabled, triggerClassName, hint, pressed }: { label: string; ariaLabel?: string; icon?: ReactNode; children: ReactNode; disabled?: boolean; triggerClassName?: string; hint?: string; pressed?: boolean }) {
  return <DropdownMenu><DropdownMenuTrigger disabled={disabled} render={icon ? <ToolButton label={ariaLabel ?? label} hint={hint} pressed={pressed} className={triggerClassName ?? "size-7"} /> : <Button variant="ghost" size="sm" className="h-7 max-w-36 gap-1 px-1.5" aria-label={ariaLabel ?? label} title={hint ? `${ariaLabel ?? label} (${hint})` : undefined} />}>{icon ?? <><span className="truncate" title={label}>{label}</span><ChevronDown className="size-3" /></>}</DropdownMenuTrigger><DropdownMenuContent>{children}</DropdownMenuContent></DropdownMenu>;
}
function LayoutPreview({ editor, id }: { editor: PptxEditorInstance; id: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (ref.current) editor.renderLayoutThumbnail(id, ref.current); }, [editor, id]);
  const { slideWidth, slideHeight } = editor.snapshot();
  const ratio = slideWidth / slideHeight;
  return <div className="presentation-layout-preview flex items-center justify-center">
    <div ref={ref} className={ratio > 16 / 9 ? "w-full" : "h-full"} style={{ aspectRatio: ratio }} />
  </div>;
}
const layoutValue = (s: EditorSnapshot) => ({ mode: s.mode, layouts: s.layouts, current: s.slides[s.currentSlide]?.layoutId });
export function LayoutMenu({ editor, insert = false, anchor }: { editor: PptxEditorInstance; insert?: boolean; anchor?: HTMLElement | null }) {
  const snapshot = usePresentationValue(editor, layoutValue);
  const activeLayout = insert ? undefined : snapshot.current;
  return <Picker anchor={anchor} label={insert ? "New slide layouts" : "Layout"} disabled={snapshot.mode === "view" || !snapshot.layouts?.length} icon={insert ? <ChevronDown /> : <LayoutTemplate className="size-4" />}>{close => <div className="grid max-h-[min(20rem,calc(var(--available-height,100dvh)-8px))] w-96 max-w-[min(80vw,calc(var(--available-width,100vw)-8px))] grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-2 overflow-auto p-1">{snapshot.layouts?.map(layout => <button type="button" key={layout.id} aria-current={activeLayout === layout.id ? "true" : undefined} title={layout.name} className="presentation-layout" onClick={() => { editor.exec({ type: insert ? "addSlide" : "applyLayout", layoutId: layout.id }); close(); editor.focus(); }}><LayoutPreview editor={editor} id={layout.id} /><span>{layout.name}</span></button>)}</div>}</Picker>;
}
function PresentationFontItems({ families, theme, current, source, choose }: {
  families: readonly string[];
  theme: ReturnType<typeof slideThemeFonts>;
  current?: string;
  source?: "major" | "minor";
  choose: (family: string) => void;
}) {
  const [query, setQuery] = useState("");
  const matches = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  const themes = [
    { label: `Headings (${theme.headings})`, family: "+mj-lt", icon: Heading, active: source === "major", available: theme.headings },
    { label: `Body (${theme.body})`, family: "+mn-lt", icon: Pilcrow, active: source === "minor", available: theme.body },
  ].filter(item => item.available && matches(item.label));
  const fonts = families.filter(matches);
  return <>
    <div className="sticky top-0 z-10 bg-popover p-1">
      <input autoFocus aria-label="Search fonts" placeholder="Search fonts"
        className="h-7 w-44 max-w-full rounded bg-muted px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={query} onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}
        onChange={event => setQuery(event.target.value)} />
    </div>
    {themes.map(item => <DropdownMenuItem key={item.family} className={item.active ? "bg-accent text-accent-foreground" : undefined}
      onClick={() => choose(item.family)}><MenuIcon icon={item.icon} /><span className="truncate" style={{ fontFamily: `${JSON.stringify(item.available)}, var(--font-sans)` }} title={item.label}>{item.label}</span></DropdownMenuItem>)}
    {themes.length > 0 && fonts.length > 0 && <DropdownMenuSeparator />}
    {themes.length === 0 && fonts.length === 0 && <p role="status" className="px-2 py-1 text-sm text-muted-foreground">No matching fonts</p>}
    {fonts.map(family => <DropdownMenuItem key={family} className={!source && current === family ? "bg-accent text-accent-foreground" : undefined}
      onClick={() => choose(family)}><MenuIcon icon={Type} /><span className="truncate" style={{ fontFamily: `${JSON.stringify(family)}, var(--font-sans)` }} title={family}>{family}</span></DropdownMenuItem>)}
  </>;
}

const chromeValue = (s: EditorSnapshot) => ({ mode: s.mode, status: s.status, selection: s.selection.kind, geometry: s.geometry?.kind, fill: s.geometry?.fill, lineColor: s.geometry?.lineColor, format: s.format, image: !!s.image, cropping: s.image?.cropping, cropShape: s.image?.shape, transparency: s.image?.transparency, table: !!s.table });
export function PresentationToolbar({ editor }: { editor: PptxEditorInstance }) {
  const state = usePresentationValue(editor, chromeValue);
  const disabled = state.mode === "view" || state.status !== "ready";
  const run = (command: EditorCommand) => { editor.exec(command); editor.focus(); };
  const file = useRef<HTMLInputElement>(null);
  const newSlideGroup = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [collapse, setCollapse] = useState(0);
  useLayoutEffect(() => {
    const row = bar.current;
    if (IS_IOS || !row) return;
    const observer = new ResizeObserver(() => {
      setWidth(row.clientWidth);
      setCollapse(0);
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    setCollapse(0);
  }, [state.geometry, state.selection, state.image, state.table, state.format?.fontFamily, state.format?.fontSize]);
  useLayoutEffect(() => {
    const row = bar.current;
    if (!IS_IOS && row && row.scrollWidth > row.clientWidth + 1 && collapse < 4) setCollapse(collapse + 1);
  }, [width, collapse, state.geometry, state.selection, state.image, state.table, state.format?.fontFamily, state.format?.fontSize]);
  const compact = collapse >= 1;
  const compactFont = collapse >= 2;
  const compactInsert = collapse >= 3;
  const narrow = collapse >= 4;
  const action = (label: string, icon: ReactNode, command: EditorCommand, pressed?: boolean) => <ToolButton label={label} hint={presentationCommandHint(command)} pressed={pressed} className="size-7" disabled={disabled || !editor.can(command).ok} onMouseDown={e => e.preventDefault()} onClick={() => run(command)}>{icon}</ToolButton>;
  const text = state.format && !state.image;
  const themeFonts = slideThemeFonts(editor.session, editor.snapshot().currentSlide);
  const fontFamilies = text ? editor.fontFamilies() : [];
  const fontTools = text && <>
    <Menu label={state.format?.fontFamily ?? "Font"} ariaLabel="Font" disabled={disabled}>
      <PresentationFontItems families={fontFamilies} theme={themeFonts} current={state.format?.fontFamily}
        source={state.format?.fontFamilyTheme} choose={family => run({ type: "setFontFamily", family })} />
    </Menu>
    <Menu label={String(state.format?.fontSize ?? 18)} ariaLabel="Font size" hint={[presentationHint("shrinkFont"), presentationHint("growFont")].join(" / ")} disabled={disabled}>{[8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 44, 48, 60, 72, 96].map(points => <DropdownMenuItem key={points} className={state.format?.fontSize === points ? "bg-accent text-accent-foreground" : undefined} onClick={() => run({ type: "setFontSize", points })}><MenuIcon icon={CaseSensitive} />{points}</DropdownMenuItem>)}</Menu></>;
  const secondaryTools = <>
    {text && <><PresentationTextColour editor={editor} disabled={disabled} colour={state.format?.color?.replace("#", "")} />
    <PresentationLink editor={editor} /><Menu label="Align" icon={<AlignLeft />} disabled={disabled}><TextAlignItems editor={editor} /></Menu><Menu label="Spacing" icon={<AlignVerticalSpaceAround />} disabled={disabled}><TextSpacingItems editor={editor} /></Menu>
      <Menu label="More text options" icon={<MoreHorizontal />} disabled={disabled}><MoreTextItems editor={editor} /></Menu></>}
    {(state.geometry === "shape" || state.geometry === "connector") && <><ColourPicker label="Fill colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.fill?.replace("#", "")} none="No fill" onChange={color => run({ type: "setShapeFill", color })} /><Picker label="Border" icon={<Pencil className="size-4" />} disabled={disabled}>{() => <div className="flex items-center gap-2"><ColourPicker label="Border colour" icon={<PaintBucket className="size-4" />} disabled={disabled} colour={state.lineColor?.replace("#", "")} none="No border" onChange={color => run({ type: "setLineColor", color })} /><Menu label="Border weight" icon={<Minus />} disabled={disabled}>{[0.5, 1, 2, 3, 4, 6, 8].map(points => <DropdownMenuItem key={points} onClick={() => run({ type: "setLineWidth", points })}><MenuIcon icon={Minus} />{points} pt</DropdownMenuItem>)}</Menu><Menu label="Line style"><LineStyleItems editor={editor} /></Menu></div>}</Picker></>}
  </>;
  const insertTools = (close?: () => void) => <>
    <ToolButton label="Text box" hint={presentationHint("textBox")} disabled={disabled || !editor.can({ type: "insertTextBox" }).ok}
      onMouseDown={event => event.preventDefault()} onClick={() => { close?.(); run({ type: "insertTextBox" }); }}><Type /></ToolButton>
    <ToolButton label="Image" hint={presentationHint("image")} disabled={disabled} onClick={() => { close?.(); file.current?.click(); }}><ImagePlus /></ToolButton>
  </>;
  const layouts = <LayoutMenu editor={editor} insert anchor={narrow ? undefined : newSlideGroup.current} />;
  const listOptions = <Menu triggerClassName="h-7 w-4" label="Bulleted list options" icon={<ChevronDown className="size-3" />} disabled={disabled}><TextListItems editor={editor} /></Menu>;
  const numberingOptions = <Menu triggerClassName="h-7 w-4" label="Numbered list options" icon={<ChevronDown className="size-3" />} disabled={disabled}><TextListItems editor={editor} numbered /></Menu>;
  const touchList = (numbered: boolean) => {
    const Icon = numbered ? ListOrdered : List;
    const active = numbered ? state.format?.numbering : state.format?.bullets;
    const label = numbered ? "Numbered list" : "Bulleted list";
    return <Menu label={label} icon={<Icon />} pressed={active} disabled={disabled}>
      <CommandItems editor={editor} actions={[[active ? "Remove list" : `Add ${label.toLowerCase()}`, Icon, { type: numbered ? "toggleNumbering" : "toggleBullets" }]]} />
      <DropdownMenuSeparator />
      <TextListItems editor={editor} numbered={numbered} />
    </Menu>;
  };
  const arrange = state.selection !== "none" && <ArrangeMenu editor={editor} compact={compact} />;
  const more = compact && (text || state.geometry === "shape" || state.geometry === "connector" || compactInsert);
  const contextFirst = IS_IOS && state.selection !== "none";
  useLayoutEffect(() => {
    if (IS_IOS && bar.current) bar.current.scrollLeft = 0;
  }, [contextFirst]);
  const insertRow = <div key="insert" className="presentation-toolbar-row">
      <div ref={newSlideGroup} className="presentation-tools-group">
        <IconTooltip label="New slide" hint={presentationHint("newSlide")}><Button variant="ghost" size="sm" aria-label="New slide" className={IS_IOS || compactInsert ? "size-7 p-0" : "h-7 gap-1 px-1.5"} disabled={disabled} onClick={() => run({ type: "addSlide" })}><Plus className="size-4" />{!IS_IOS && !compactInsert && "New slide"}</Button></IconTooltip>
        {!narrow && layouts}
      </div>
      <div className="presentation-tools-group" data-presentation-insert>
        {!compactInsert && insertTools()}
        <input ref={file} hidden type="file" accept="image/*" onChange={async event => {
          const image = event.target.files?.[0]; if (!image) return;
          event.target.value = "";
          const handle = JSON.stringify(editor.getDocumentHandle()), slide = editor.snapshot().currentSlide;
          try {
            const bytes = new Uint8Array(await image.arrayBuffer());
            const bitmap = await createImageBitmap(image);
            try {
              if (handle !== JSON.stringify(editor.getDocumentHandle()) || slide !== editor.snapshot().currentSlide) return;
              run({ type: "insertImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height });
            } finally { bitmap.close(); }
          } catch { toast.error("This picture could not be opened."); }
        }} />
        <Menu label="Shape" icon={<Shapes />} hint={presentationHint("shape")} disabled={disabled}><ShapeMenuItems /></Menu><span title={presentationHint("table")}><TablePicker disabled={disabled} icon={<Table2 className="size-4" />} insert={(rows, cols) => run({ type: "insertTable", rows, cols })} /></span>
      </div>
    </div>;
  const contextRow = <div key="context" className="presentation-toolbar-row">
      <div className="presentation-tools-group presentation-context-tools">
        {state.selection === "none" && <><PresentationBackground editor={editor} disabled={disabled} /><LayoutMenu editor={editor} /></>}
        {state.image && <>{action("Crop", <Crop />, { type: "toggleCrop" }, state.cropping)}<PresentationImageTools editor={editor} /></>}
        {!compactFont && !IS_IOS && fontTools}
        {text && <>
          {action("Bold", <Bold />, { type: "toggleBold" }, state.format?.bold)}{action("Italic", <Italic />, { type: "toggleItalic" }, state.format?.italic)}{action("Underline", <Underline />, { type: "toggleUnderline" }, state.format?.underline)}
          {IS_IOS ? <>{touchList(false)}{touchList(true)}</> : <>
          <span className="flex items-center">{action("Bulleted list", <List />, { type: "toggleBullets" }, state.format?.bullets)}{!narrow && listOptions}</span>
          <span className="flex items-center">{action("Numbered list", <ListOrdered />, { type: "toggleNumbering" }, state.format?.numbering)}{!narrow && numberingOptions}</span>
          </>}
        </>}
        {IS_IOS && fontTools}
        {IS_IOS && <Menu label="Object actions" icon={<Clipboard />} disabled={disabled}>
          <DropdownMenuItem disabled={state.selection === "none"} onClick={() => void presentationClipboard(editor, "cut")}>Cut</DropdownMenuItem>
          <DropdownMenuItem disabled={state.selection === "none"} onClick={() => void presentationClipboard(editor, "copy")}>Copy</DropdownMenuItem>
          <DropdownMenuItem onClick={() => void presentationClipboard(editor, "paste")}>Paste</DropdownMenuItem>
          <DropdownMenuSeparator />
          <CommandItems editor={editor} actions={[["Duplicate", CopyPlus, { type: "duplicate" }], ["Delete", Trash2, { type: "delete" }]]} />
        </Menu>}
        {!compact && secondaryTools}
        {more && <Picker label="More formatting" disabled={disabled} icon={<MoreHorizontal />}>{close => <div className="flex max-h-[calc(var(--available-height,100dvh)-8px)] max-w-[min(20rem,calc(100vw-24px))] flex-wrap items-center gap-1 overflow-y-auto p-1">
          {compactFont && fontTools}
          {text && narrow && <>
            <Menu label="Bulleted list options" icon={<List />}><TextListItems editor={editor} /></Menu>
            <Menu label="Numbered list options" icon={<ListOrdered />}><TextListItems editor={editor} numbered /></Menu>
          </>}
          {secondaryTools}
          {compactInsert && insertTools(close)}
          {narrow && <>{layouts}{arrange}</>}
        </div>}</Picker>}
      </div>
      {!narrow && arrange}
    </div>;
  return <div ref={bar} role="toolbar" aria-label="Presentation formatting" className="presentation-toolbar">
    {contextFirst ? [contextRow, insertRow] : [insertRow, contextRow]}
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
