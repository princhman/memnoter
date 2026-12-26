import { useState, type MouseEvent } from "react";
import { ChevronRight, Ellipsis } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { clock, lectureCommand } from "@/lib/lecture";
import { chatDeletion, chatLabel, chatOf, deletion, isOther, transcriptRows, type Range, type Transcript, type TranscriptView } from "@/lib/lecture-transcript";
import { queryClient } from "@/lib/query-client";
import { cn } from "@/lib/utils";

type Target = { index: number; first: number; last: number; chat?: number; row: string; cuts: string };

/** The lines a text selection reaches, when the line asked about is one of them. */
function selected(element: Element, index: number) {
  const selection = window.getSelection();
  const list = element.closest("[data-transcript]");
  if (!selection || selection.isCollapsed || !list) return [index, index];
  const range = selection.getRangeAt(0);
  const found = Array.from(list.querySelectorAll<HTMLElement>("[data-line] [data-words]"))
    .filter(node => range.intersectsNode(node) && selection.toString().trim())
    .map(node => Number(node.closest<HTMLElement>("[data-line]")!.dataset.line));
  return found.includes(index) ? [Math.min(...found), Math.max(...found)] : [index, index];
}

export function TranscriptLines({ documentId, transcript, view, onView, open, onToggle, onPlay, canDelete }: {
  documentId: string;
  transcript: Transcript;
  view: TranscriptView;
  onView: (view: TranscriptView) => void;
  open: ReadonlySet<number>;
  onToggle: (chat: number) => void;
  onPlay: (ms: number) => void;
  canDelete: boolean;
}) {
  // What was picked holds times and line numbers that another cut moves, so it
  // is dropped as soon as the transcript has one.
  const cuts = JSON.stringify(transcript.cuts ?? []);
  const [picked, setMenu] = useState<Target | null>(null);
  const [pending, setPending] = useState<ReturnType<typeof deletion> & { cuts: string } | null>(null);
  const menu = picked?.cuts === cuts ? picked : null;
  const asking = pending?.cuts === cuts ? pending : null;
  const setAsking = (next: ReturnType<typeof deletion> | null) => setPending(next && { ...next, cuts });
  const [deleting, setDeleting] = useState(false);
  const { lines, chats = [] } = transcript;

  const show = (event: MouseEvent, row: string, index: number, chat?: number, whole?: number[]) => {
    const [first, last] = whole ? [whole[0], whole[whole.length - 1]] : selected(event.currentTarget, index);
    setMenu({ row, index, first, last, chat, cuts });
  };
  const remove = async ({ range, cuts }: { range: Range; cuts: string }) => {
    setDeleting(true);
    try {
      await lectureCommand("recording_cut", { documentId, ranges: [range], cuts: JSON.parse(cuts) });
      await queryClient.invalidateQueries({ queryKey: ["recording-transcript", documentId] });
      setAsking(null);
    } catch (error) {
      toast.error("That part could not be deleted", { description: String(error instanceof Error ? error.message : error) });
    } finally { setDeleting(false); }
  };

  const actions = (row: string, index: number, chat?: number, whole?: number[]) => {
    const line = lines[index];
    const hide = !whole && isOther(line);
    if (!hide && !canDelete) return <span className="w-6 shrink-0 any-pointer-coarse:w-8" />;
    const shown = menu?.row === row;
    const several = !!shown && menu.last > menu.first;
    // Known whether or not chats are folded.
    const stretch = chat ?? chatOf(line, chats);
    return (
      <DropdownMenu open={shown} onOpenChange={next => { if (!next) setMenu(null); }}>
        <DropdownMenuTrigger aria-label={whole ? "Chat options" : "Line options"}
          onClick={event => show(event, row, index, chat, whole)}
          // One line of text tall, so every row keeps the same height. On touch the
          // 44 point target reaches past the row without taking room in it.
          className={cn("relative flex h-5 w-6 shrink-0 cursor-pointer select-none items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100 any-pointer-coarse:w-8 any-pointer-coarse:opacity-100 any-pointer-coarse:after:absolute any-pointer-coarse:after:-inset-x-1.5 any-pointer-coarse:after:-inset-y-3", shown && "opacity-100")}>
          <Ellipsis className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
          {hide && <DropdownMenuItem onClick={() => onView({ ...view, hidden: [...view.hidden, line.voice!] })}>Hide this voice</DropdownMenuItem>}
          {canDelete && stretch >= 0 && <DropdownMenuItem variant="destructive" onClick={() => setAsking(chatDeletion(transcript, stretch))}>
            Delete this chat
          </DropdownMenuItem>}
          {canDelete && !whole && <DropdownMenuItem variant="destructive" onClick={() => setAsking(deletion(transcript, menu!.first, menu!.last))}>
            {several ? "Delete these lines" : "Delete this line"}
          </DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const menuAt = (row: string, index: number, chat?: number, whole?: number[]) => (event: MouseEvent) => {
    if (!canDelete && (whole || !isOther(lines[index]))) return;
    event.preventDefault();
    event.stopPropagation();
    show(event, row, index, chat, whole);
  };

  return (
    <div data-transcript className="flex w-full flex-col">
      {transcriptRows(transcript, view, open).map(row => {
        if (row.kind === "hidden") return (
          <div key={`hidden-${row.index}`} className="flex items-center gap-2 px-1 py-0.5 text-xs text-muted-foreground select-none">
            <span className="w-14 shrink-0 border-t border-border" />
            {row.count === 1 ? "1 line hidden" : `${row.count} lines hidden`}
          </div>
        );
        if (row.kind === "chat") {
          const key = `chat-${row.chat}`;
          return (
            <div key={key} className="group flex items-center gap-1 rounded select-none hover:bg-accent" onContextMenu={menuAt(key, row.indexes[0], row.chat, row.indexes)}>
              <button type="button" aria-expanded={row.open} onClick={() => onToggle(row.chat)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 px-1 py-0.5 text-left text-sm text-muted-foreground">
                <span className="w-14 shrink-0 tabular-nums">{clock(chats[row.chat][0] / 1000)}</span>
                <ChevronRight aria-hidden className={cn("size-4", row.open && "rotate-90")} />
                {row.open ? "Chat" : chatLabel(chats[row.chat])}
              </button>
              {actions(key, row.indexes[0], row.chat, row.indexes)}
            </div>
          );
        }
        const line = lines[row.index];
        const key = `line-${row.index}`;
        const play = () => { if (window.getSelection()?.isCollapsed !== false) onPlay(line.t); };
        return (
          <div key={key} data-line={row.index} data-voice={line.voice} onContextMenu={menuAt(key, row.index, row.chat)}
            // A right-click or the line's menu must not drop the selected lines.
            onMouseDown={event => { if (event.button !== 0 || (event.target as Element).closest("button")) event.preventDefault(); }}
            className="group flex w-full items-start gap-1 rounded px-1 py-0.5 text-sm hover:bg-accent hover:text-accent-foreground">
            <div role="button" tabIndex={0} onClick={play}
              onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPlay(line.t); } }}
              className="flex min-w-0 flex-1 cursor-pointer gap-3 text-left select-text">
              <span className="w-14 shrink-0 tabular-nums text-muted-foreground select-none">{clock(line.t / 1000)}</span>
              <span data-words className={cn("min-w-0 flex-1", isOther(line) && "border-l-2 border-border pl-2 text-muted-foreground")}>{line.text}</span>
            </div>
            {actions(key, row.index, row.chat)}
          </div>
        );
      })}
      <Dialog open={!!asking} onOpenChange={next => { if (!next && !deleting) setAsking(null); }}>
        {asking && <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete {clock(asking.range[0] / 1000)} to {clock(asking.range[1] / 1000)}?</DialogTitle>
            <DialogDescription>
              The audio and words are removed from this recording here, and on your other devices when they next sync. This cannot be undone.
              {asking.lecturer && <strong className="mt-2 block text-foreground">The lecturer is speaking in this part.</strong>}
              <span className="mt-2 block">Earlier backups, copies you exported, and the sync server’s encrypted history of the words can still hold this part.</span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={deleting} onClick={() => setAsking(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={deleting} onClick={() => void remove(asking)}>{deleting ? "Deleting…" : "Delete"}</Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
    </div>
  );
}
