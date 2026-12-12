import { IS_APPLE } from "@/lib/platform";
import { wordKeys } from "../shortcuts";
import { useEffect, useState, type ReactNode } from "react";
import {
  Download, Eye, ListTree, MessageSquare, MessageSquarePlus, MoreHorizontal, MoveHorizontal,
  Pencil, Printer, Replace, Ruler, Scan, Search, TextCursorInput, ZoomOut, ZoomIn, type LucideIcon,
} from "lucide-react";
import { HistoryButtons } from "@/components/undo-redo";
import { ToolButton } from "@/components/ui/tool-button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, WordFocus, type WordControlsProps } from "./shared";
import { toast } from "sonner";

import { formatKeys } from "@/lib/shortcuts";

export function WordDocumentControls(props: WordControlsProps & { beside?: ReactNode; paneHistory?: boolean }) {
  const {
    editor,
    mode,
    setMode,
    disabled,
    comments,
    setComments,
    zoom,
    onZoom,
    onFitWidth,
    fitWidth,
    outline,
    setOutline,
    ruler,
    setRuler,
    onDownload,
    onPrint,
  } = props;
  const [count, setCount] = useState<{
    pages: number;
    words: number;
    characters: number;
    compact: number;
  } | null>(null);
  const changeMode = (nextMode: WordControlsProps["mode"]) => {
    setMode(nextMode);
    requestAnimationFrame(() => editor.current?.focus());
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
          (IS_APPLE ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (!view || view.composing || !(event.target instanceof Element) || !view.dom.contains(event.target)) return;
      const field = event.target.closest('input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])');
      if (field && field !== view.dom) return;
      if (event.shiftKey ? event.key !== "+" : !["+", "=", "-", "0"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (event.key === "0") onZoom(1);
      else onZoom(Math.max(.25, Math.min(3, zoom / 100 + (event.key === "-" ? -.1 : .1))));
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [editor, onZoom, zoom]);
  const item = (label: string, icon: LucideIcon, action: () => void, checked?: boolean, hint?: string) => (
    <MenuItem key={label} label={label} icon={icon} action={action} checked={checked} hint={hint} />
  );
  return (
    <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}>
      <div className="flex shrink-0 items-center gap-1" aria-label="Document controls">
        {props.paneHistory && <WordHistory {...props} />}
        <div className="word-header-zoom flex items-center gap-1 mr-3">
          <ToolButton label="Zoom out" hint={formatKeys("Mod--")} disabled={zoom <= 25} onClick={() => onZoom(Math.max(.25, zoom / 100 - .1))}><ZoomOut /></ToolButton>
          <span className="min-w-8 text-center text-[11px] tabular-nums text-muted-foreground" aria-label="Zoom level">{zoom}%</span>
          <ToolButton label="Zoom in" hint={formatKeys("Mod-=")} disabled={zoom >= 300} onClick={() => onZoom(Math.min(3, zoom / 100 + .1))}><ZoomIn /></ToolButton>
        </div>
        <Menu
          label={mode === "editing" ? "Editing" : mode === "suggesting" ? "Suggesting" : "Viewing"}
          disabled={disabled}
          className={mode === "editing" ? "" : "text-primary"}
        >
          {item("Editing", Pencil, () => changeMode("editing"), mode === "editing")}
          {item("Suggesting", MessageSquarePlus, () => changeMode("suggesting"), mode === "suggesting")}
          {item("Viewing", Eye, () => changeMode("viewing"), mode === "viewing")}
        </Menu>
        <ToolButton
          label="Comments and changes"
          className="size-7"
          pressed={comments}
          onClick={() => setComments(!comments)}
        >
          <MessageSquare />
        </ToolButton>
        {props.beside}
        <Menu label="More" icon={<MoreHorizontal className="size-4" />} chevron={false}>
          {item("Find", Search, () => editor.current?.openFind(), undefined, wordKeys.find)}
          <MenuItem label="Find and replace" icon={Replace} action={() => editor.current?.openReplace()} disabled={disabled || mode === "viewing"} hint={wordKeys.replace} />
          {item("Outline", ListTree, () => setOutline(!outline), outline)}
          {item("Ruler", Ruler, () => setRuler(!ruler), ruler)}
          <DropdownMenuSeparator />
          <div className="word-menu-zoom items-center gap-1 px-1.5 py-1">
            <Search aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="mr-auto text-sm">Zoom</span>
            <ToolButton label="Zoom out" hint={formatKeys("Mod--")} disabled={zoom <= 25} onClick={() => onZoom(Math.max(.25, zoom / 100 - .1))}><ZoomOut /></ToolButton>
            <span className="min-w-10 text-center text-xs tabular-nums">{zoom}%</span>
            <ToolButton label="Zoom in" hint={formatKeys("Mod-=")} disabled={zoom >= 300} onClick={() => onZoom(Math.min(3, zoom / 100 + .1))}><ZoomIn /></ToolButton>
          </div>
          {item("Fit width", MoveHorizontal, onFitWidth, fitWidth)}
          {item("Actual size", Scan, () => onZoom(1), !fitWidth && zoom === 100)}
          <DropdownMenuSeparator />
          {item("Word count", TextCursorInput, () => {
            const state = editor.current?.getEditor()?.getState();
            const text = state?.doc.textBetween(0, state.doc.content.size, "\n", " ") ?? "";
            setCount({
              pages: editor.current?.getEditor()?.getLayout()?.pages.length ?? 0,
              words: text.trim().split(/\s+/u).filter(Boolean).length,
              characters: [...text].length,
              compact: [...text.replace(/\s/gu, "")].length,
            });
          })}
          <DropdownMenuSeparator />
          {item("Download .docx", Download, () => {
            void onDownload().catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not download document"),
            );
          })}
          {item("Print / Save as PDF", Printer, onPrint)}
        </Menu>
        {count && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setCount(null);
            }}
          >
            <DialogContent>
              <DialogTitle>Word count</DialogTitle>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt>Pages</dt>
                <dd>{count.pages}</dd>
                <dt>Words</dt>
                <dd>{count.words}</dd>
                <dt>Characters</dt>
                <dd>{count.characters}</dd>
                <dt>Characters without spaces</dt>
                <dd>{count.compact}</dd>
              </dl>
            </DialogContent>
          </Dialog>
        )}
      </div>
    </WordFocus>
  );
}


export function WordHistory(props: WordControlsProps) {
  const readonly = props.disabled || props.mode === "viewing";
  return <HistoryButtons canUndo={!readonly && props.canUndo} canRedo={!readonly && props.canRedo}
    onUndo={() => { props.editor.current?.undo(); props.editor.current?.focus(); }}
    onRedo={() => { props.editor.current?.redo(); props.editor.current?.focus(); }} />;
}
