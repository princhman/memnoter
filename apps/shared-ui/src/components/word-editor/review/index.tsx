import { useEffect, useState, useSyncExternalStore, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { DocxEditorRef } from "@stll/folio-react";
import type { CanonicalCommentRequest } from "@stll/folio-core/types/canonicalComments";
import { Button } from "@/components/ui/button";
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
function EditComment({ comment, apply }: { comment: Comment; apply: (request: CanonicalCommentRequest) => boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(wordText(comment.content));
  return editing ? <form className="word-comment-edit" onClick={event => event.stopPropagation()} onSubmit={event => {
    event.preventDefault();
    const paragraph = comment.content.find(block => block.type === "paragraph");
    if (!paragraph) return;
    if (apply({ type: "update", id: comment.id, content: [{ ...paragraph, content: [{ type: "run", content: [{ type: "text", text }] }] }] })) setEditing(false);
  }}><textarea aria-label="Edit comment" autoFocus value={text} onChange={event => setText(event.target.value)} /><div className="flex justify-end gap-1"><Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>Cancel</Button><Button type="submit" size="sm" disabled={!text.trim()}>Save</Button></div></form> : <Button size="sm" variant="ghost" onClick={event => { event.stopPropagation(); setEditing(true); setText(wordText(comment.content)); }}>Edit</Button>;
}
export function ReviewTools({ editor, source, disabled, onChange }: { editor: RefObject<DocxEditorRef | null>; source: { subscribe: (listener: () => void) => () => void; getSnapshot: () => unknown }; disabled: boolean; onChange: () => void }) {
  useSyncExternalStore(source.subscribe, source.getSnapshot);
  const [panel, setPanel] = useState<"changes" | "resolved" | null>(null);
  const [cards, setCards] = useState<HTMLElement[]>([]);
  const [version, setVersion] = useState(0);
  const comments = editor.current?.getEditor()?.getCanonicalComments() ?? [];
  const changes = editor.current?.getTrackedChanges() ?? [];
  const resolved = comments.filter(comment => comment.done && comment.parentId === undefined);
  useEffect(() => {
    const root = editor.current?.getScrollRoot(); if (!root) return;
    const scan = () => {
      const next = Array.from(root.querySelectorAll<HTMLElement>(".docx-comment-card[data-comment-id]"));
      setCards(previous => previous.length === next.length && previous.every((card, index) => card === next[index]) ? previous : next);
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
    {cards.map(card => {
      const comment = comments.find(comment => String(comment.id) === card.dataset.commentId);
      return comment && !disabled ? createPortal(<EditComment comment={comment} apply={apply} />, card, String(comment.id)) : null;
    })}
    <div className="word-review-tools">
      <div className="flex justify-end gap-1">
        {comments.length === 0 && changes.length === 0 && <p className="px-3 py-2 text-muted-foreground">No comments or suggested changes</p>}
        {changes.length > 0 && <Button size="sm" variant="ghost" aria-expanded={panel === "changes"} onClick={() => setPanel(panel === "changes" ? null : "changes")}>Changes ({changes.length})</Button>}
        {resolved.length > 0 && <Button size="sm" variant="ghost" aria-expanded={panel === "resolved"} onClick={() => setPanel(panel === "resolved" ? null : "resolved")}>Resolved ({resolved.length})</Button>}
      </div>
      {panel && <aside className="word-review-history" aria-label={panel === "changes" ? "Suggested changes" : "Resolved comments"} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setPanel(null); } }}>
        {panel === "changes" ? <>
          <div className="flex gap-1"><Button size="sm" disabled={disabled} onClick={() => { changes.forEach(change => resolveChange(change.id, true)); setPanel(null); }}>Accept all</Button><Button variant="ghost" size="sm" disabled={disabled} onClick={() => { changes.forEach(change => resolveChange(change.id, false)); setPanel(null); }}>Reject all</Button></div>
          {changes.length === 0 && <p>No suggested changes</p>}
          {changes.map(change => <article className="word-review-change" key={change.id}>
            <button className="text-left" onClick={() => editor.current?.scrollToAIEditOperation(change.id)}><span className="block font-medium">{change.author || "You"}</span><span className="block text-xs text-muted-foreground">{change.type === "insertion" ? "Insert" : change.type === "deletion" ? "Delete" : change.type}</span><span className="whitespace-pre-wrap">{change.text}</span></button>
            <div className="mt-2 flex gap-1"><Button size="sm" disabled={disabled} onClick={() => resolveChange(change.id, true)}>Accept</Button><Button size="sm" variant="ghost" disabled={disabled} onClick={() => resolveChange(change.id, false)}>Reject</Button></div>
          </article>)}
        </> : resolved.length === 0 ? <p>No resolved comments</p> : resolved.map(comment => <article className="word-review-change" key={comment.id}><p className="font-medium">{comment.author}</p><p className="whitespace-pre-wrap">{wordText(comment.content)}</p><Button size="sm" variant="ghost" disabled={disabled} onClick={() => apply({type:"resolve",id:comment.id,status:"open"})}>Reopen</Button></article>)}
      </aside>}
    </div>
  </>;
}
