import { useState } from "react";
import { Pencil, Eye, PenLine, MessageSquare, MoreHorizontal } from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Menu, MenuItem, WordFocus, type WordControlsProps } from "./shared";
import { toast } from "sonner";

export function WordDocumentControls(props: WordControlsProps) {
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
  const ModeIcon = mode === "viewing" ? Eye : mode === "suggesting" ? PenLine : Pencil;
  const item = (label: string, action: () => void, checked?: boolean) => (
    <MenuItem key={label} label={label} action={action} checked={checked} />
  );
  return (
    <WordFocus value={() => editor.current?.getEditorRef()?.getActiveView()?.dom ?? false}>
      <div className="flex shrink-0 items-center gap-1" aria-label="Document controls">
        <Menu
          label={mode === "editing" ? "Editing" : mode === "suggesting" ? "Suggesting" : "Viewing"}
          disabled={disabled}
          icon={
            <>
              <ModeIcon className="size-4" />
              <span className="text-xs">
                {mode === "editing" ? "Editing" : mode === "suggesting" ? "Suggesting" : "Viewing"}
              </span>
            </>
          }
        >
          {item("Editing", () => changeMode("editing"), mode === "editing")}
          {item("Suggesting", () => changeMode("suggesting"), mode === "suggesting")}
          {item("Viewing", () => changeMode("viewing"), mode === "viewing")}
        </Menu>
        <ToolButton
          label="Comments and changes"
          className="size-7"
          pressed={comments}
          onClick={() => setComments(!comments)}
        >
          <MessageSquare />
        </ToolButton>
        <Menu label={`${zoom}%`}>
          {item("Fit width", onFitWidth, fitWidth)}
          {[50, 75, 100, 125, 150, 200].map((value) =>
            item(`${value}%`, () => onZoom(value / 100), !fitWidth && zoom === value),
          )}
        </Menu>
        <Menu label="More" icon={<MoreHorizontal className="size-4" />}>
          {item("Find and replace", () => editor.current?.openReplace())}
          {item("Word count", () => {
            const state = editor.current?.getEditor()?.getState();
            const text = state?.doc.textBetween(0, state.doc.content.size, "\n", " ") ?? "";
            setCount({
              pages: editor.current?.getEditor()?.getLayout()?.pages.length ?? 0,
              words: text.trim().split(/\s+/u).filter(Boolean).length,
              characters: [...text].length,
              compact: [...text.replace(/\s/gu, "")].length,
            });
          })}
          {item(outline ? "Hide outline" : "Show outline", () => setOutline(!outline))}
          {item(ruler ? "Hide ruler" : "Show ruler", () => setRuler(!ruler))}
          {item("Print / Save as PDF", onPrint)}
          {item("Download .docx", () => {
            void onDownload().catch((error) =>
              toast.error(error instanceof Error ? error.message : "Could not download document"),
            );
          })}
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
