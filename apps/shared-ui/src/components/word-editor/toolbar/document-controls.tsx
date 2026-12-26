import { DocumentZoom } from "../../document-zoom";
import { ZOOM_MAX, ZOOM_MIN, ZOOM_STEP } from "@stll/folio-core/utils/zoom";
import { IS_APPLE, IS_IOS, IS_IPAD } from "@/lib/platform";
import { wordKeys } from "../shortcuts";
import { useEffect, useState, type ReactNode } from "react";
import {
  Download, Eye, FolderOpen, ListTree, MessageSquare, MessageSquarePlus, MoreHorizontal, MoveHorizontal,
  Pencil, Printer, Replace, Ruler, Scaling, Scan, Search, TextCursorInput, type LucideIcon,
} from "lucide-react";
import { HistoryButtons } from "@/components/undo-redo";
import { canRevealDocument, revealDocumentLabel } from "@/lib/documents";
import { ToolButton } from "@/components/ui/tool-button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Menu, MenuItem, WordFocus, type WordControlsProps } from "./shared";
import { toast } from "sonner";

import { formatKeys } from "@/lib/shortcuts";

function stepZoom(percent: number, direction: -1 | 1) {
  return Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, percent / 100 + direction * ZOOM_STEP));
}

export function WordDocumentControls(props: WordControlsProps & { beside?: ReactNode; paneHistory?: boolean; zoomInMenu: boolean }) {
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
      else onZoom(stepZoom(zoom, event.key === "-" ? -1 : 1));
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [editor, onZoom, zoom]);
  const item = (label: string, icon: LucideIcon, action: () => void, checked?: boolean, hint?: string) => (
    <MenuItem key={label} label={label} icon={icon} action={action} checked={checked} hint={hint} />
  );
  const showZoomMenu = IS_IOS && !IS_IPAD;
  const zoomItems = <>
    {props.zoomInMenu && <WordZoom inMenu zoom={zoom} onZoom={onZoom} />}
    {item("Fit width", MoveHorizontal, onFitWidth, fitWidth)}
    {item("Actual size", Scan, () => onZoom(1), !fitWidth && zoom === 100, "Mod-0")}
  </>;
  return (
    <WordFocus value={() => {
      // An exiting menu must not move focus out of the next menu or dialog.
      if (document.querySelector('[data-slot="dropdown-menu-content"][data-open], [role="dialog"][data-open]')) return false;
      return editor.current?.getEditorRef()?.getActiveView()?.dom ?? false;
    }}>
      <div className="flex shrink-0 items-center gap-1" aria-label="Document controls">
        {props.paneHistory && <WordHistory {...props} />}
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
        {showZoomMenu && <Menu label="Zoom" icon={<Scaling className="size-4" />} chevron={false}>
          {zoomItems}
        </Menu>}
        <Menu label="More" icon={<MoreHorizontal className="size-4" />} chevron={false}>
          {item("Find", Search, () => editor.current?.openFind(), undefined, wordKeys.find)}
          <MenuItem label="Find and replace" icon={Replace} action={() => editor.current?.openReplace()} disabled={disabled || mode === "viewing"} hint={wordKeys.replace} />
          <DropdownMenuSeparator />
          {item("Outline", ListTree, () => setOutline(!outline), outline)}
          {mode !== "viewing" && item("Ruler", Ruler, () => setRuler(!ruler), ruler)}
          {!showZoomMenu && <><DropdownMenuSeparator />{zoomItems}</>}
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
          {item(canRevealDocument() ? revealDocumentLabel : "Download .docx", canRevealDocument() ? FolderOpen : Download, () => {
            void onDownload().catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not open the document's file"),
            );
          })}
          {item("Print / Save as PDF", Printer, onPrint)}
        </Menu>
        {props.beside}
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


export function WordZoom({ zoom, onZoom, inMenu }: Pick<WordControlsProps, "zoom" | "onZoom"> & { inMenu?: boolean }) {
  return <DocumentZoom inMenu={inMenu} percent={zoom} canDecrease={zoom > ZOOM_MIN * 100} canIncrease={zoom < ZOOM_MAX * 100}
    outHint={formatKeys("Mod-−")} inHint={formatKeys("Mod-=")}
    decrease={() => onZoom(stepZoom(zoom, -1))} increase={() => onZoom(stepZoom(zoom, 1))} />;
}

export function WordHistory(props: WordControlsProps) {
  const readonly = props.disabled || props.mode === "viewing";
  return <HistoryButtons canUndo={!readonly && props.canUndo} canRedo={!readonly && props.canRedo}
    onUndo={() => { props.editor.current?.undo(); props.editor.current?.focus(); }}
    onRedo={() => { props.editor.current?.redo(); props.editor.current?.focus(); }} />;
}
