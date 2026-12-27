import { useEffect, useRef, useState, type RefObject } from "react";
import { MessageSquare, Trash2, X } from "lucide-react";
import { mergePdfComment, type PdfAnnotationColor } from "@/lib/pdf-annotations";
import { PdfHighlightColors } from "./pdf-highlight-colors";
import { Button } from "./ui/button";
import { menuRowClass, surfaceClass } from "./ui/surface";
import { ToolButton } from "./ui/tool-button";

// The toolbar can wrap independently of the page. Keep both annotation
// surfaces within the visible reader and use their actual expanded size.
export function pdfAnnotationPosition(root: HTMLElement | null, viewport: HTMLElement | null, menu: HTMLElement | null, bounds: DOMRect) {
  const host = root?.getBoundingClientRect();
  const pane = viewport?.getBoundingClientRect();
  const top = host && pane ? pane.top - host.top + 8 : 8;
  const height = menu ? menu.scrollHeight : 0;
  const maxTop = (host && pane ? pane.bottom - host.top : host?.height ?? 400) - height - 8;
  const below = bounds.bottom - (host?.top ?? 0) + 6;
  const above = bounds.top - (host?.top ?? 0) - height - 6;
  const maxLeft = (viewport?.clientWidth ?? host?.width ?? 280) - (menu?.offsetWidth ?? 256) - 8;
  return {
    left: Math.max(8, Math.min(maxLeft, bounds.left - (host?.left ?? 0))),
    top: Math.max(top, Math.min(maxTop, below > maxTop && above >= top ? above : below)),
  };
}

export function PdfAnnotationPopover({ menuRef, position, body, required, disabled, saving, persistenceError, onRetry, onSave, onDelete, onClose, color, onColorChange }: {
  menuRef?: RefObject<HTMLDivElement | null>;
  color: PdfAnnotationColor;
  onColorChange?: (color: PdfAnnotationColor) => void;
  position: { left: number; top: number };
  body: string;
  required: boolean;
  disabled: boolean;
  saving: boolean;
  persistenceError: string | null;
  onRetry: () => void;
  onSave: (body: string, base: string) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  useEffect(() => {
    if (draft?.value === body) setDraft(null);
  }, [draft, body]);
  const value = draft?.value ?? body;
  const base = draft?.base ?? body;
  const conflict = mergePdfComment(base, value, body) === null;
  const canSave = !conflict && value !== body && (!required || !!value.trim());
  const [commenting, setCommenting] = useState(required || !!body);
  const showComment = commenting || !!body || !!draft;
  const [error, setError] = useState("");
  const localHost = useRef<HTMLDivElement>(null);
  const host = menuRef ?? localHost;
  const returnFocus = useRef(document.activeElement);
  const restoreFocus = useRef(true);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    (host.current?.querySelector("textarea") ?? host.current)?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || host.current?.contains(event.target)) return;
      restoreFocus.current = false;
      close.current();
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      const previous = returnFocus.current;
      if (restoreFocus.current && previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [host]);
  const attempt = (fn: () => void) => { try { fn(); setError(""); } catch (error) { setError(error instanceof Error ? error.message : String(error)); } };
  return <div ref={host} role="dialog" aria-label="PDF annotation" tabIndex={-1} className={`${surfaceClass} absolute z-40 w-64 max-w-[calc(100%-1rem)] p-1 text-xs outline-none`} style={{ left: position.left, top: position.top, maxHeight: `calc(100% - ${position.top + 8}px)`, overflowY: "auto" }} onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onClose(); }
    if (event.key === "Tab") {
      const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),textarea:not(:disabled)"));
      const next = event.shiftKey ? controls[controls.length - 1] : controls[0];
      if (document.activeElement === host.current || document.activeElement === (event.shiftKey ? controls[0] : controls[controls.length - 1])) { event.preventDefault(); next?.focus(); }
    }
  }}>
    <div data-pdf-comment-content>
      {onColorChange && <div className="mb-2"><PdfHighlightColors color={color} disabled={disabled} onChange={color => attempt(() => onColorChange(color))} /></div>}
      {showComment && <textarea autoFocus aria-label={required ? "Comment" : "Comment (optional)"} placeholder={required ? "Add a comment" : "Add a comment (optional)"} className="block min-h-20 w-full resize-y rounded-md bg-muted p-2 text-sm text-foreground placeholder:text-muted-foreground pointer-coarse:text-base focus-visible:outline-2 focus-visible:outline-ring" value={value} onChange={event => setDraft(event.target.value === body || event.target.value === base ? null : { base, value: event.target.value })} />}
      {conflict && <div role="alert" className="grid grid-cols-1 gap-1 p-1">
        <p>This comment changed elsewhere. Latest version</p>
        <p className="min-w-0 max-h-24 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{body || "Empty comment"}</p>
        <div className="flex flex-wrap gap-1">
          <Button size="xs" variant="outline" onClick={() => setDraft(null)}>Use latest</Button>
          <Button size="xs" variant="outline" onClick={() => setDraft({ base: body, value })}>Keep my draft</Button>
        </div>
      </div>}
      <div className="mt-2 flex flex-wrap items-center gap-1">
        {onDelete && <ToolButton size="icon-xs" label="Delete annotation" className="text-muted-foreground hover:text-destructive" disabled={disabled} onClick={() => attempt(onDelete)}><Trash2 /></ToolButton>}
        {!showComment && <button type="button" className={`${menuRowClass} flex-1`} disabled={disabled} onClick={() => setCommenting(true)}><MessageSquare aria-hidden="true" />Add comment</button>}
        {showComment && <Button size="xs" className="ml-auto" variant={canSave ? "default" : "secondary"} disabled={disabled || !canSave} onClick={() => attempt(() => onSave(value, base))}>Save</Button>}
        <ToolButton size="icon-xs" className="pdf-menu-close shrink-0" label="Close annotation" onClick={onClose}><X /></ToolButton>
      </div>
      {saving && <p role="status">Saving annotations…</p>}
      {(error || persistenceError) && <p role="alert" className="mt-2 text-destructive [overflow-wrap:anywhere]">{error || persistenceError}</p>}
      {persistenceError && <button type="button" className={menuRowClass} disabled={disabled} onClick={() => attempt(onRetry)}>Retry saving</button>}
    </div>
  </div>;
}
