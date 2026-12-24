import { IS_IOS } from "@/lib/platform";
import { paintedImage, selectedWordImage } from "../image-selection";
import { connectTableResizing } from "../table-resizing";
import { Kbd } from "@/components/ui/kbd";
import { formatKeys } from "@/lib/shortcuts";
import { wordKeys } from "../shortcuts";
import { Suspense, useContext, useLayoutEffect, useRef, useState, Fragment, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Command, Selection } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import * as commands from "@stll/folio-core/prosemirror";
import { paintedStartSelector, readPaintedStart, readPaintedEnd, PAINTED_RANGE_SELECTOR } from "@stll/folio-core/utils/paintedPositions";
import { expectTableAttrs } from "@stll/folio-core/prosemirror/attrs";
import { applyImageWrapType } from "@stll/folio-core/prosemirror/commands/image";
import { isWordDrawing, useEditWordDrawing } from "../drawing";
import { TablePropertiesDialog } from "@stll/folio-react/dialogs";
import {
  AlignCenter, AlignLeft, AlignRight, AlignVerticalSpaceBetween, ArrowLeftRight, BringToFront,
  Captions, Columns3, FoldHorizontal, Grid2x2, Grid2x2X, Grid3x3, ImagePlus, MoreHorizontal,
  PaintBucket, PanelTop, Pencil, Pipette, Scaling, SendToBack, Square, Subtitles, TableProperties, TextCursorInput,
  Trash2, WrapText, type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
import { TableActionButtons, type TableAction } from "@/components/table-bubble-actions";
import { TableControlsView, type TablePlacement } from "@/components/table-controls-view";
import { ImageActionsMenu } from "@/components/image-actions-menu";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuGroup, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "@/components/ui/dropdown-menu";
import { WordFocus, type WordControlsProps } from "./shared";
import { replaceWordText } from "../story-edit";
import { captionCommandLabel } from "../caption";
import { ColourPicker } from "./pickers";

export const tableCommands = {
  mergeCells: "mergeCells", splitCell: "splitCell", addRowBefore: "addRowAbove", addRowAfter: "addRowBelow",
  addColumnBefore: "addColumnLeft", addColumnAfter: "addColumnRight", deleteRow: "deleteRow", deleteColumn: "deleteColumn", deleteTable: "deleteTable",
} as const;

type Placement = { kind: "table"; rect: TablePlacement; fullWidth: boolean; tablePos: number; caret: boolean; toolbar: { left: number; top: number; maxWidth: number } | null } | { kind: "image"; left: number; top: number };

export function ContextTools({ editor, selection, disabled, run, onCaption, onImageProperties, onReplaceImage, onImageSize }: Pick<WordControlsProps, "editor" | "selection" | "disabled"> & {
  run: (command: Command) => void;
  onCaption: (tablePos?: number) => void;
  onImageProperties: () => void;
  onReplaceImage: () => void;
  onImageSize: () => void;
}) {
  const editDrawing = useEditWordDrawing(editor);
  const state = editor.current?.getEditor()?.getState();
  const table = state ? commands.getTableContext(state) : null;
  const [placement, setPlacement] = useState<Placement | null>(null);
  const [properties, setProperties] = useState(false);
  const [tableMenuOpen, setTableMenuOpen] = useState(false);
  const tableSelection = useRef<Selection | null>(null);
  const tableProperties = useRef<ReturnType<typeof expectTableAttrs> | undefined>(undefined);
  const overlay = useRef<HTMLDivElement>(null);
  const finalFocus = useContext(WordFocus);
  const activeView = editor.current?.getEditorRef()?.getActiveView();
  const scrollRoot = editor.current?.getScrollRoot();
  const schedulePlacement = useRef(() => {});
  const showTableActions = placement?.kind === "table" && placement.caret;
  useLayoutEffect(() => { schedulePlacement.current(); }, [selection, showTableActions]);
  useLayoutEffect(() => {
    const view = editor.current?.getEditorRef()?.getActiveView();
    const host = view?.dom.closest(".word-editor");
    const scroll = editor.current?.getScrollRoot();
    if (!host || !view || !scroll || disabled) { setPlacement(null); return; }
    let hovered: HTMLElement | null = null;
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;
    const update = () => {
      frame = 0;
      const current = editor.current?.getEditorRef()?.getActiveView();
      if (!current) return;
      const context = commands.getTableContext(current.state);
      const selectedImage = selectedWordImage(current.state.selection)?.from ?? null;
      // A menu in another pane must not revive this pane's selection controls.
      const focused = current.hasFocus() || !!overlay.current?.contains(document.activeElement)
        || !!overlay.current?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]');
      if (!hovered?.isConnected && (!focused || !context.isInTable && selectedImage === null)) { setPlacement(null); return; }
      const clip = scroll.getBoundingClientRect();
      const clipLeft = Math.max(8, clip.left), clipRight = Math.min(innerWidth - 24, clip.right - 24);
      const clipTop = Math.max(0, clip.top), clipBottom = Math.min(innerHeight - 20, clip.bottom - 20);
      const caret = host.querySelector<HTMLElement>('[data-testid="caret"]')?.getBoundingClientRect();
      const parts = context.isInTable && context.tablePos !== undefined ? Array.from(host.querySelectorAll<HTMLElement>(`.layout-page .layout-table${paintedStartSelector(context.tablePos)}`)) : [];
      // A logical table can paint on several pages. Follow the part containing the caret.
      const active = parts.find(part => {
        const rect = part.getBoundingClientRect();
        return caret && caret.top >= rect.top - 1 && caret.top < rect.bottom;
      }) ?? parts.find(part => Array.from(part.querySelectorAll<HTMLElement>(PAINTED_RANGE_SELECTOR)).some(cell => {
        const from = readPaintedStart(cell), to = readPaintedEnd(cell);
        return from !== undefined && to !== undefined && current.state.selection.head >= from && current.state.selection.head <= to;
      })) ?? parts[0];
      const target = focused && selectedImage !== null
        ? host.querySelector<HTMLElement>(`.layout-page ${paintedImage}${paintedStartSelector(selectedImage)}`)
        : hovered?.isConnected ? hovered : focused ? active : null;
      const bounds = target?.getBoundingClientRect();
      if (!target || !bounds || bounds.bottom < clipTop || bounds.top > Math.min(innerHeight, clip.bottom)) { setPlacement(null); return; }
      if (!target.matches('.layout-table')) {
        // The table clip reserves space for edge buttons. Images have only
        // the 28px menu trigger, inset 8px as in Notes.
        const right = Math.min(innerWidth, clip.right);
        const bottom = Math.min(innerHeight, clip.bottom);
        if (bounds.right <= clipLeft || bounds.left >= right) { setPlacement(null); return; }
        setPlacement({
          kind: "image",
          left: Math.max(clipLeft, Math.min(bounds.right, right) - 36),
          top: Math.max(clipTop, Math.min(bounds.top + 8, bottom - 36)),
        });
        return;
      }
      const tablePos = readPaintedStart(target);
      const left = Math.max(bounds.left, clipLeft), right = Math.min(bounds.right, clipRight);
      const top = Math.max(bounds.top, clipTop), bottom = Math.min(bounds.bottom, clipBottom);
      if (tablePos === undefined || right <= left || bottom <= top) { setPlacement(null); return; }
      const toolbarBounds = overlay.current?.querySelector('[role="toolbar"]')?.getBoundingClientRect();
      const toolbarHeight = toolbarBounds?.height ?? 40;
      const toolbarWidth = toolbarBounds?.width ?? 400;
      let toolbarTop: number | null = bounds.top - toolbarHeight - 6 >= clipTop
        ? bounds.top - toolbarHeight - 6
        : bounds.bottom + 26 + toolbarHeight <= clipBottom
          ? bounds.bottom + 26
          : clipTop + 4;
      // A long table can fill the pane. Keep its bar visible without covering the caret line.
      if (toolbarTop >= bounds.top && caret && toolbarTop < caret.bottom + 4 && toolbarTop + toolbarHeight > caret.top - 4) {
        toolbarTop = caret.bottom + 8 + toolbarHeight <= clipBottom ? caret.bottom + 8
          : caret.top - toolbarHeight - 8 >= clipTop ? caret.top - toolbarHeight - 8 : null;
      }
      const content = target.closest(".layout-page-content");
      const fullWidth = !!content && bounds.width >= content.getBoundingClientRect().width - 1;
      const next: Placement = { kind: "table", tablePos, fullWidth, rect: { left, right, top, bottom }, caret: focused && target === active && (IS_IOS || current.state.selection.empty || !!context.hasMultiCellSelection), toolbar: toolbarTop === null ? null : { left: Math.max(clipLeft, Math.min(left, clipRight - toolbarWidth)), top: toolbarTop, maxWidth: clipRight - clipLeft } };
      setPlacement(previous => previous?.kind === "table" && previous.tablePos === next.tablePos
        && previous.fullWidth === fullWidth && previous.caret === next.caret && previous.rect.left === left && previous.rect.right === right
        && previous.rect.top === top && previous.rect.bottom === bottom
        && previous.toolbar?.left === next.toolbar?.left && previous.toolbar?.top === next.toolbar?.top
        && previous.toolbar?.maxWidth === next.toolbar?.maxWidth ? previous : next);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const disconnectResize = connectTableResizing(host, view, schedule);
    const track = (target: Element | null, x: number, y: number) => {
      if (overlay.current?.contains(target) || target?.closest('[data-slot="dropdown-menu-content"]')) return;
      const table = target && host.contains(target) ? target.closest<HTMLElement>(".layout-table") : null;
      // Keep the append buttons reachable across the resize gutter.
      if (!table && hovered?.isConnected) {
        const rect = hovered.getBoundingClientRect();
        if (y >= rect.bottom && y <= rect.bottom + 24 && x >= rect.left && x <= rect.right) return;
        if (x >= rect.right && x <= rect.right + 24 && y >= rect.top && y <= rect.bottom) return;
      }
      if (hovered === table) return;
      hovered = table;
      schedule();
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === "touch" || !(event.target instanceof Element)) return;
      pointer = { x: event.clientX, y: event.clientY };
      track(event.target, pointer.x, pointer.y);
    };
    const scrolled = () => {
      if (pointer && hovered) track(document.elementFromPoint(pointer.x, pointer.y), pointer.x, pointer.y);
      schedule();
    };
    const leave = () => { pointer = null; hovered = null; schedule(); };
    schedulePlacement.current = schedule;
    schedule();
    document.addEventListener("pointermove", over);
    document.addEventListener("pointerleave", leave);
    document.addEventListener("focusin", schedule);
    document.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", schedule);
    const observer = new ResizeObserver(schedule); observer.observe(scroll);
    const stop = editor.current?.onLayoutChange(schedule);
    return () => {
      disconnectResize();
      schedulePlacement.current = () => {};
      cancelAnimationFrame(frame); observer.disconnect(); stop?.();
      document.removeEventListener("pointermove", over); document.removeEventListener("pointerleave", leave);
      document.removeEventListener("focusin", schedule); document.removeEventListener("scroll", scrolled, true); window.removeEventListener("resize", schedule);
    };
  }, [editor, disabled, activeView, scrollRoot]);

  const command = (action: TableAction) => commands.singletonManager.requireCommand(tableCommands[action])();
  const enabled = (action: TableAction) => !disabled && !!state && command(action)(state);
  const item = (label: string, Icon: LucideIcon, action: () => void, hint?: string) => <DropdownMenuItem key={label} disabled={disabled} onClick={action}><Icon aria-hidden="true" className="size-4 shrink-0" />{label}{hint && <Kbd className="ml-auto">{formatKeys(hint)}</Kbd>}</DropdownMenuItem>;
  const append = (column: boolean) => {
    if (placement?.kind !== "table") return;
    const view = editor.current?.getEditorRef()?.getActiveView();
    const node = view?.state.doc.nodeAt(placement.tablePos);
    if (!view || !node) return;
    const map = TableMap.get(node);
    const lastCell = placement.tablePos + 1 + map.map[map.map.length - 1];
    view.dispatch(view.state.tr.setSelection(CellSelection.create(view.state.doc, lastCell)));
    run(command(column ? "addColumnAfter" : "addRowAfter"));
  };
  const justification = table?.table && expectTableAttrs(table.table).justification;
  const tableCaption = placement?.kind === "table" && captionCommandLabel(editor.current, placement.tablePos);
  return <>
    {placement && createPortal(placement.kind === "table" ? <TableControlsView ref={overlay} edgeButtonOffset={6} placement={placement.rect} caret={placement.caret} toolbarPosition={placement.toolbar} append={append}>
      <TableActionButtons enabled={enabled} run={action => run(command(action))}
        alignment={justification === "end" ? "right" : justification === "start" ? "left" : justification ?? "left"}
        fullWidth={placement.fullWidth} align={value => run(commands.setTableProperties({ justification: value }))}>
        <DropdownMenu open={tableMenuOpen} onOpenChange={setTableMenuOpen}>
          <IconTooltip label="More table options"><DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label="More table options" />}><MoreHorizontal /></DropdownMenuTrigger></IconTooltip>
          <DropdownMenuContent finalFocus={finalFocus}>
            <DropdownMenuGroup>

              <ColourPicker submenu label="Cell shading" icon={<PaintBucket aria-hidden="true" className="size-4 shrink-0" />} colour={table?.cellBackgroundColor} disabled={disabled} none="None" onChange={value => { run(commands.setCellFillColor(value)); setTableMenuOpen(false); }} />
              <ColourPicker submenu label="Border colour" icon={<Pipette aria-hidden="true" className="size-4 shrink-0" />} disabled={disabled} none="Automatic" onChange={value => { run(commands.setTableBorderColor(value ?? "000000")); setTableMenuOpen(false); }} />
              <DropdownMenuSub><DropdownMenuSubTrigger><Grid2x2 aria-hidden="true" className="size-4 shrink-0" />Table borders</DropdownMenuSubTrigger><DropdownMenuSubContent>
                {item("All borders", Grid3x3, () => run(commands.setTableBorders("all", { style: "single", size: 4, color: { rgb: "000000" } })))}
                {item("Outside borders", Square, () => run(commands.setTableBorders("outside")))}
                {item("Inside borders", Columns3, () => run(commands.setTableBorders("inside")))}
                {item("Remove borders", Grid2x2X, () => run(commands.setTableBorderPreset("none")))}
              </DropdownMenuSubContent></DropdownMenuSub>
            </DropdownMenuGroup><DropdownMenuSeparator />
            <DropdownMenuGroup>
              {item("Distribute columns", ArrowLeftRight, () => run(commands.distributeColumns()))}
              {item("Fit columns to content", FoldHorizontal, () => run(commands.autoFitContents()))}
              {item("Repeat header row", PanelTop, () => run(commands.toggleHeaderRow()))}
              {tableCaption && item(tableCaption, Subtitles, () => onCaption(placement.tablePos), wordKeys.caption)}
              {item("Table properties", TableProperties, () => {
                tableSelection.current = editor.current?.getEditorRef()?.getActiveView()?.state.selection ?? null;
                tableProperties.current = table?.table ? expectTableAttrs(table.table) : undefined; setProperties(true);
              })}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableActionButtons>
    </TableControlsView> : <div ref={overlay} className="fixed z-40" style={{ left: placement.left, top: placement.top }} onMouseDown={event => event.preventDefault()}>
      <ImageActionsMenu label="Image actions" finalFocus={finalFocus}>
        <WordImageMenuItems onCaption={() => onCaption()} editor={editor} disabled={disabled} run={run} onImageSize={onImageSize} onImageProperties={onImageProperties} onReplaceImage={onReplaceImage} onEditDrawing={editDrawing} />
      </ImageActionsMenu>
    </div>, document.body)}
    <Suspense fallback={null}>{properties && <TablePropertiesDialog isOpen currentProps={tableProperties.current} onClose={() => setProperties(false)} onApply={value => {
      const view = editor.current?.getEditorRef()?.getActiveView(); if (view && tableSelection.current) view.dispatch(view.state.tr.setSelection(tableSelection.current));
      run(commands.setTableProperties(value)); setProperties(false);
    }} />}</Suspense>
  </>;
}

type WordImageActionsProps = Pick<WordControlsProps, "editor" | "disabled"> & {
  onCaption: () => void;
  run: (command: Command) => void; onImageSize: () => void; onImageProperties: () => void; onReplaceImage: () => void;
  onEditDrawing?: () => void;
};
export type WordImageAction = { kind: "action"; label: string; icon: ReactNode; action: () => void; hint?: string; destructive?: boolean } | {
  kind: "submenu"; label: string; icon: ReactNode; children: { label: string; icon: ReactNode; action: () => void }[];
};

export function wordImageActions({ editor, run, onCaption, onImageSize, onImageProperties, onReplaceImage, onEditDrawing }: WordImageActionsProps): WordImageAction[] {
  const state = editor.current?.getEditorRef()?.getActiveView()?.state;
  const selection = selectedWordImage(state?.selection);
  if (!selection) return [];
  const image = selection.from;
  const actions: WordImageAction[] = [
    ...(onEditDrawing && isWordDrawing(selection.node) ? [{ kind: "action", label: "Edit drawing", icon: <Pencil aria-hidden="true" className="size-4 shrink-0" />, action: onEditDrawing } as const] : []),
    { kind: "action", label: "Size", icon: <Scaling aria-hidden="true" className="size-4 shrink-0" />, action: onImageSize },
    { kind: "submenu", label: "Text wrapping", icon: <WrapText aria-hidden="true" className="size-4 shrink-0" />, children:
      [
        { label: "In line", value: "inline", Icon: TextCursorInput },
        { label: "Wrap text", value: "square", Icon: WrapText },
        { label: "Top and bottom", value: "topAndBottom", Icon: AlignVerticalSpaceBetween },
        { label: "Behind text", value: "behind", Icon: SendToBack },
        { label: "In front of text", value: "inFront", Icon: BringToFront },
      ].map(({ label, value, Icon }) => ({ label, icon: <Icon aria-hidden="true" className="size-4 shrink-0" />, action: () => {
        const view = editor.current?.getEditorRef()?.getActiveView();
        if (view && selectedWordImage(view.state.selection)?.eq(selection)) { applyImageWrapType(view, image, value); view.focus(); }
      } })) },
  ];
  if (!selection.node.attrs.wrapType || selection.node.attrs.wrapType === "inline") actions.push({ kind: "submenu", label: "Alignment", icon: <AlignLeft aria-hidden="true" className="size-4 shrink-0" />, children: [
    { label: "Left", icon: <AlignLeft aria-hidden="true" className="size-4 shrink-0" />, action: () => run(commands.alignLeft) },
    { label: "Centre", icon: <AlignCenter aria-hidden="true" className="size-4 shrink-0" />, action: () => run(commands.alignCenter) },
    { label: "Right", icon: <AlignRight aria-hidden="true" className="size-4 shrink-0" />, action: () => run(commands.alignRight) },
  ] });
  const caption = captionCommandLabel(editor.current);
  if (caption) actions.push({ kind: "action", label: caption, icon: <Subtitles aria-hidden="true" className="size-4 shrink-0" />, action: () => onCaption(), hint: wordKeys.caption });
  actions.push(
    { kind: "action", label: "Alt text and title", icon: <Captions aria-hidden="true" className="size-4 shrink-0" />, action: onImageProperties },
    { kind: "action", label: "Replace image", icon: <ImagePlus aria-hidden="true" className="size-4 shrink-0" />, action: onReplaceImage },
    { kind: "action", label: "Remove image", icon: <Trash2 aria-hidden="true" className="size-4 shrink-0" />, destructive: true, action: () => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (view && selectedWordImage(view.state.selection)?.eq(selection)) { replaceWordText(editor, { from: image, to: image + 1, text: "" }); view.focus(); }
    } },
  );
  return actions;
}

export function WordImageMenuItems(props: WordImageActionsProps) {
  return wordImageActions(props).map(item => <Fragment key={item.label}>
    {(item.label === "Replace image" || item.label === "Remove image") && <DropdownMenuSeparator />}
    {item.kind === "submenu" ? <DropdownMenuSub><DropdownMenuSubTrigger disabled={props.disabled}>{item.icon}{item.label}</DropdownMenuSubTrigger><DropdownMenuSubContent>
      {item.children.map(child => <DropdownMenuItem key={child.label} disabled={props.disabled} onClick={child.action}>{child.icon}{child.label}</DropdownMenuItem>)}
    </DropdownMenuSubContent></DropdownMenuSub> : <DropdownMenuItem disabled={props.disabled} variant={item.destructive ? "destructive" : "default"} onClick={item.action}>{item.icon}{item.label}{item.hint && <Kbd className="ml-auto">{formatKeys(item.hint)}</Kbd>}</DropdownMenuItem>}
  </Fragment>);
}
