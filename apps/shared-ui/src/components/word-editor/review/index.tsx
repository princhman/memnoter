import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import type { DocxEditorRef } from "@stll/folio-react";
import type { CanonicalCommentRequest } from "@stll/folio-core/types/canonicalComments";
import { Button } from "@/components/ui/button";
import { surfaceClass } from "@/components/ui/surface";
import { CircleCheck, MoreHorizontal, Pencil, Send, Trash2 } from "lucide-react";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import { ToolButton } from "@/components/ui/tool-button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { toast } from "sonner";

type Engine = NonNullable<ReturnType<DocxEditorRef["getEditor"]>>;
type Comment = NonNullable<ReturnType<Engine["getCanonicalComments"]>>[number];
export function wordText(value: unknown): string {
  if (Array.isArray(value)) return value.map(wordText).join("");
  if (typeof value !== "object" || value === null) return "";
  if ("text" in value && typeof value.text === "string") return value.text;
  if ("content" in value) return wordText(value.content);
  return "";
}
type CommentCard = {
  card: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
  expanded: boolean;
};

function CommentControls({ target, comment, author, disabled, apply }: {
  target: CommentCard;
  comment: Comment;
  author: string;
  disabled: boolean;
  apply: (request: CanonicalCommentRequest) => boolean;
}) {
  const { header, body, expanded } = target;
  const [edit, setEdit] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const menuButton = useRef<HTMLButtonElement>(null);
  const replyInput = useRef<HTMLInputElement>(null);
  const editingFromMenu = useRef(false);
  const isReply = comment.parentId !== undefined;
  const options = isReply ? "Reply options" : "More options";
  const canEdit = !disabled && (isReply || expanded);
  const canReply = !disabled && !isReply && expanded && !comment.done;

  const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
  const finishEditing = () => {
    editingFromMenu.current = false;
    setEdit(null);
    menuButton.current?.focus({ preventScroll: true });
  };

  return <>
    {createPortal(<div className="word-comment-actions" onClick={stopPropagation} onKeyDown={stopPropagation}>
      {canEdit && <>
        {!isReply && !comment.done && <ToolButton label="Resolve" size="icon-xs" className="text-muted-foreground" onClick={() => apply({ type: "resolve", id: comment.id, status: "resolved" })}>
          <CircleCheck className="size-3.5" />
        </ToolButton>}
        <DropdownMenu modal={false}>
          <IconTooltip label={options}>
            <DropdownMenuTrigger render={<Button ref={menuButton} size="icon-xs" variant="ghost" className="text-muted-foreground" aria-label={options} />}>
              <MoreHorizontal className="size-3.5" />
            </DropdownMenuTrigger>
          </IconTooltip>
          <DropdownMenuContent align="end" finalFocus={() => !editingFromMenu.current}>
            <DropdownMenuItem onClick={() => {
              editingFromMenu.current = true;
              setEdit(wordText(comment.content));
            }}><Pencil aria-hidden="true" />Edit</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => apply({ type: "delete", id: comment.id })}>
              <Trash2 aria-hidden="true" />Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>}
    </div>, header)}
    {canEdit && edit !== null && createPortal(<form className="word-comment-edit" onClick={stopPropagation} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        finishEditing();
      }
    }} onSubmit={event => {
      event.preventDefault();
      const paragraph = comment.content.find(block => block.type === "paragraph");
      if (!paragraph || !edit.trim()) return;
      if (apply({ type: "update", id: comment.id, content: [{ ...paragraph, content: [{ type: "run", content: [{ type: "text", text: edit }] }] }] })) finishEditing();
    }}>
      <textarea aria-label="Edit comment" autoFocus value={edit} onChange={event => setEdit(event.target.value)} />
      <div className="flex justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" onClick={finishEditing}>Cancel</Button>
        <Button type="submit" size="sm" disabled={!edit.trim()}>Save</Button>
      </div>
    </form>, body)}
    {canReply && <form className="word-comment-composer" onClick={stopPropagation} onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        setReply("");
        menuButton.current?.focus({ preventScroll: true });
      }
    }} onSubmit={event => {
      event.preventDefault();
      const text = reply.trim();
      if (text && apply({ type: "create", text, author, anchor: { kind: "reply", parentId: comment.id } })) {
        setReply("");
        replyInput.current?.focus({ preventScroll: true });
      }
    }}>
      <input ref={replyInput} type="text" aria-label="Reply" placeholder="Reply" value={reply} onChange={event => setReply(event.target.value)} />
      <Button type="submit" size="sm" disabled={!reply.trim()}><Send data-icon="inline-start" />Reply</Button>
    </form>}
  </>;
}
function ChangeCards({ editor, sidebar, changes, disabled, resolve }: { editor: RefObject<DocxEditorRef | null>; sidebar: HTMLElement; changes: ReturnType<DocxEditorRef["getTrackedChanges"]>; disabled: boolean; resolve: (id: number, accept: boolean) => void }) {
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = editor.current?.getScrollRoot();
    const column = container.current;
    if (!root || !column) return;
    const opacity = sidebar.style.opacity;
    const pointerEvents = sidebar.style.pointerEvents;
    sidebar.style.opacity = "1";
    sidebar.style.pointerEvents = "auto";
    const position = () => {
      sidebar.querySelectorAll("textarea").forEach(textarea => {
        if (!textarea.closest(".docx-comment-card")) textarea.parentElement?.setAttribute("data-word-comment-composer", "");
      });
      if (sidebar.dataset.folioCommentsSurface === "drawer") {
        for (const card of column.children) if (card instanceof HTMLElement) {
          if (card.style.position !== "relative") card.style.position = "relative";
          if (card.style.top) card.style.top = "";
        }
        return;
      }
      const top = column.getBoundingClientRect().top;
      const occupied = Array.from(sidebar.querySelectorAll<HTMLElement>(".docx-comment-card, [data-word-comment-composer]"), card => {
        const box = card.getBoundingClientRect(); return { start: box.top - top, end: box.bottom - top };
      });
      for (const change of changes) {
        const card = column.querySelector<HTMLElement>(`[data-review-id="${change.id}"]`);
        if (!card) continue;
        const anchor = root.querySelector<HTMLElement>(`[data-revision-id="${change.id}"]`);
        let y = Math.max(0, anchor ? anchor.getBoundingClientRect().top - top : 0);
        occupied.sort((a, b) => a.start - b.start);
        for (const interval of occupied) if (y < interval.end + 12 && y + card.offsetHeight + 12 > interval.start) y = interval.end + 12;
        if (card.style.position !== "absolute") card.style.position = "absolute";
        if (card.style.top !== `${y}px`) card.style.top = `${y}px`;
        occupied.push({ start: y, end: y + card.offsetHeight });
      }
    };
    let frame = 0;
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(position); };
    position();
    const resize = new ResizeObserver(schedule); resize.observe(root); resize.observe(column); resize.observe(sidebar);
    const mutations = new MutationObserver(schedule);
    mutations.observe(root, { childList: true, subtree: true });
    mutations.observe(sidebar, { attributes: true, subtree: true, attributeFilter: ["style"] });
    root.addEventListener("scroll", schedule, { passive: true });
    return () => { cancelAnimationFrame(frame); resize.disconnect(); mutations.disconnect(); root.removeEventListener("scroll", schedule); sidebar.style.opacity = opacity; sidebar.style.pointerEvents = pointerEvents; };
  }, [editor, sidebar, changes]);
  return <div ref={container} className="word-change-column" role="complementary" aria-label="Suggested changes">{changes.map(change => <article data-review-id={change.id} className="word-review-change" key={change.id}>
    <button className="max-w-full text-left" onClick={() => editor.current?.scrollToAIEditOperation(change.id)}><span className="block font-medium">{change.author || "You"}</span><span className="block text-xs text-muted-foreground">{change.type === "insertion" ? "Insert" : change.type === "deletion" ? "Delete" : change.type}</span><span className="whitespace-pre-wrap">{change.text}</span></button>
    <div className="mt-2 flex gap-1"><Button size="sm" disabled={disabled} onClick={() => resolve(change.id, true)}>Accept</Button><Button size="sm" variant="ghost" disabled={disabled} onClick={() => resolve(change.id, false)}>Reject</Button></div>
  </article>)}</div>;
}
export function ReviewTools({ editor, source, author, disabled, onChange }: { author: string; editor: RefObject<DocxEditorRef | null>; source: { subscribe: (listener: () => void) => () => void; getSnapshot: () => unknown }; disabled: boolean; onChange: () => void }) {
  useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [panel, setPanel] = useState<"changes" | "resolved" | null>(null);
  const [cards, setCards] = useState<CommentCard[]>([]);
  const [sidebar, setSidebar] = useState<HTMLElement | null>(null);
  const tools = useRef<HTMLDivElement>(null);
  const [version, setVersion] = useState(0);
  const comments = editor.current?.getEditor()?.getCanonicalComments() ?? [];
  const changes = editor.current?.getTrackedChanges() ?? [];
  const resolved = comments.filter(comment => comment.done && comment.parentId === undefined);
  const showTools = changes.length > 0 || resolved.length > 0;
  useLayoutEffect(() => {
    const header = tools.current;
    if (!sidebar || !header) return;
    const measure = () => sidebar.style.setProperty("--word-review-offset", `${header.offsetTop + header.offsetHeight + 4}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => { observer.disconnect(); sidebar.style.removeProperty("--word-review-offset"); };
  }, [sidebar, showTools]);
  useEffect(() => {
    const root = editor.current?.getScrollRoot(); if (!root) return;
    const scan = () => {
      setSidebar(root.querySelector<HTMLElement>(".docx-comments-sidebar"));
      // Folio owns card positioning, selection and collapsed reply previews.
      const next = Array.from(root.querySelectorAll<HTMLElement>(".docx-comment-card[data-comment-id], .word-comment-reply[data-comment-id]")).flatMap(card => {
        const header = card.firstElementChild;
        const body = header?.nextElementSibling;
        if (!(header instanceof HTMLElement) || !(body instanceof HTMLElement)) return [];
        const expanded = card.matches(".docx-comment-card") && !!card.querySelector(":scope > div[role='presentation']");
        return [{ card, header, body, expanded }];
      });
      setCards(previous => previous.length === next.length && previous.every((entry, index) =>
        entry.card === next[index].card && entry.header === next[index].header &&
        entry.body === next[index].body && entry.expanded === next[index].expanded
      ) ? previous : next);
    };
    scan(); const observer = new MutationObserver(scan); observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [editor, version]);
  const apply = (request: CanonicalCommentRequest) => {
    if (disabled) return false;
    const result = editor.current?.getEditor()?.applyCanonicalComment(request);
    if (result?.status === "refused") { toast.error(result.message); return false; }
    if (result?.status === "applied") { onChange(); if (request.type === "resolve" && request.status === "open") setPanel(null); }
    setVersion(value => value + 1);
    return result?.status === "applied";
  };
  const resolveChange = (id: number, accept: boolean) => {
    if (disabled) return;
    if (accept) editor.current?.acceptAIEditOperation(id); else editor.current?.rejectAIEditOperation(id);
    onChange();
    setVersion(value => value + 1);
  };
  return <>
    {cards.map(target => {
      const comment = comments.find(comment => String(comment.id) === target.card.dataset.commentId);
      return comment && createPortal(<CommentControls target={target} comment={comment} author={author} disabled={disabled} apply={apply} />, target.card, String(comment.id));
    })}
    {sidebar && showTools && createPortal(<div ref={tools} className="word-review-tools">
      <div className="flex justify-end gap-1">
        {changes.length > 0 && <Button size="sm" variant="ghost" aria-expanded={panel === "changes"} onClick={() => setPanel(panel === "changes" ? null : "changes")}>Changes ({changes.length})</Button>}
        {resolved.length > 0 && <Button size="sm" variant="ghost" aria-expanded={panel === "resolved"} onClick={() => setPanel(panel === "resolved" ? null : "resolved")}>Resolved ({resolved.length})</Button>}
      </div>
      {panel === "changes" && sidebar?.firstElementChild instanceof HTMLElement && createPortal(<ChangeCards editor={editor} sidebar={sidebar} changes={changes} disabled={disabled} resolve={resolveChange} />, sidebar.firstElementChild)}
      {panel === "changes" && <div className="flex justify-end gap-1"><Button size="sm" disabled={disabled} onClick={() => { changes.forEach(change => resolveChange(change.id, true)); setPanel(null); }}>Accept all</Button><Button variant="ghost" size="sm" disabled={disabled} onClick={() => { changes.forEach(change => resolveChange(change.id, false)); setPanel(null); }}>Reject all</Button></div>}
      {panel === "resolved" && <aside className={`word-review-history ${surfaceClass}`} aria-label="Resolved comments" onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setPanel(null); } }}>
        {resolved.length === 0 ? <p>No resolved comments</p> : resolved.map(comment => <article className="word-review-change" key={comment.id}><p className="font-medium">{comment.author}</p><p className="whitespace-pre-wrap">{wordText(comment.content)}</p><Button size="sm" variant="ghost" disabled={disabled} onClick={() => apply({type:"resolve",id:comment.id,status:"open"})}>Reopen</Button></article>)}
      </aside>}
    </div>, sidebar)}
  </>;
}
