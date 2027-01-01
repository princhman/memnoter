import { InkToolbar, paintLasso, useInkEditor } from "./ink-editor";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { call, isNativeHost } from "@/lib/backend";
import { openDraft, withDrawingLock } from "@/lib/portable-draft";
import { watchWindowClose } from "@/lib/write-lifecycle";
import type { FileType } from "@/lib/content";
import { imageAnnotationSource, parseImageAnnotation, parseInk, paintInk, inkCanvasSize, type InkDocument, type PaperStyle } from "@/lib/portable-ink";
import { AlertDialog } from "@base-ui/react/alert-dialog";
import { Menu } from "@base-ui/react/menu";
import { Check, Ellipsis } from "lucide-react";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { DialogOverlay, DialogHeader, DialogFooter } from "./ui/dialog";
import { surfaceClass } from "./ui/surface";

const PAPER_STYLES = { blank: "Blank", lined: "Lined", grid: "Grid" } as const;
type Request = { moduleId: string; imageId: string; sourceId?: string | null; displayLabel?: string; backgroundFileId?: string; inline?: { anchor: HTMLElement; signal: AbortSignal };
  annotationStore?: { width: number; height: number; load: () => InkDocument | null; save: (document: InkDocument) => void } };
export type DrawingResult = { draftId?: string | null; status: "save" | "cancel" | "discarded"; source?: FileType; preview?: FileType; width?: number; height?: number; expectedSourceId: string | null; asCopy: boolean; hasChanges: boolean };
// Like the Mac editor: keep the page width, crop the height to the ink plus a
// 24pt margin (240pt when empty). The source keeps the whole paper.
function previewCanvas(doc: InkDocument, background?: HTMLImageElement) {
  const page = document.createElement("canvas");
  const { width, height } = background
    ? inkCanvasSize({ width: background.naturalWidth, height: background.naturalHeight })
    : inkCanvasSize(doc, 2);
  page.width = width; page.height = height;
  if (background) {
    const context = page.getContext("2d")!;
    context.drawImage(background, 0, 0, width, height);
    paintInk(page, doc, true, undefined, { strokes: doc.portable.strokes });
    return page;
  }
  paintInk(page, { ...doc, paperStyle: "blank" });
  const scale = height / doc.height;
  const pixels = page.getContext("2d")!.getImageData(0, 0, width, height).data;
  const inked = (y: number) => { for (let i = y * width * 4, end = i + width * 4; i < end; i += 4) if (pixels[i] < 250 || pixels[i + 1] < 250 || pixels[i + 2] < 250) return true; return false; };
  let first = 0; while (first < height && !inked(first)) first++;
  let last = height - 1; while (last > first && !inked(last)) last--;
  const pad = Math.round(24 * scale);
  const top = first >= height ? 0 : Math.max(0, first - pad);
  const bottom = first >= height ? Math.min(height, Math.round(240 * scale)) : Math.min(height, last + 1 + pad);
  const cropHeight = Math.max(1, bottom - top) / scale;
  const out = document.createElement("canvas");
  const size = inkCanvasSize({ width: doc.width, height: cropHeight }, 2);
  out.width = size.width;
  out.height = size.height;
  paintInk(out, doc, true, { top: top / scale, height: cropHeight });
  return out;
}
let active = false;
export async function openPortableDrawing(request: Request): Promise<DrawingResult> {
  if (active) throw new Error("Close the current drawing first.");
  active = true;
  try {
    return await withDrawingLock(request, () => editPortableDrawing(request));
  } finally { active = false; }
}
async function editPortableDrawing(request: Request) {
  let background: HTMLImageElement | undefined;
  const backgroundUrl = request.backgroundFileId ? await imageUrl(request.moduleId, request.backgroundFileId) : undefined;
  try {
    if (backgroundUrl) {
      background = new Image();
      background.src = backgroundUrl;
      await background.decode();
    }
    return await showPortableDrawing(request, background);
  } finally {
    if (backgroundUrl) URL.revokeObjectURL(backgroundUrl);
  }
}
async function imageUrl(moduleId: string, fileId: string) {
  const { bytes, file_type } = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId, fileId });
  return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: file_type }));
}
async function showPortableDrawing(request: Request, background?: HTMLImageElement) {
  const session = openDraft(request);
  const retained = session.retained;
  const imageSize = request.annotationStore ?? (background && { width: background.naturalWidth, height: background.naturalHeight });
  const parseSource = imageSize ? parseImageAnnotation : parseInk;
  let initial: InkDocument = { version: 2, nativeData: "", paperStyle: "blank", width: 1024, height: 1440, portable: { version: 1, strokes: [] } };
  if (imageSize) {
    const scale = Math.min(1024 / imageSize.width, 8192 / imageSize.height);
    initial.width = Math.max(1, imageSize.width * scale);
    initial.height = Math.max(1, imageSize.height * scale);
  }
  let base = request.sourceId ?? null;
  if (retained) {
    const draft: unknown = JSON.parse(retained);
    if (!draft || typeof draft !== "object" || !("document" in draft) || !("base" in draft) || (draft.base !== null && typeof draft.base !== "string")) throw new Error("The local drawing draft cannot be read. Its data has been retained.");
    initial = parseSource(draft.document); base = draft.base;
  } else if (request.sourceId) {
    const file = await call<{ bytes: number[] }>("read_file", { moduleId: request.moduleId, fileId: request.sourceId });
    const source: unknown = JSON.parse(new TextDecoder().decode(new Uint8Array(file.bytes)));
    initial = parseSource(source);
  } else if (request.annotationStore) {
    initial = request.annotationStore.load() ?? initial;
  }
  if (request.inline?.signal.aborted) return { status: "cancel", hasChanges: !!retained, expectedSourceId: base, asCopy: false } satisfies DrawingResult;
  return await new Promise<DrawingResult>(resolve => {
    const host = document.createElement("div");
    (request.inline?.anchor ?? document.body).append(host);
    if (request.inline) host.className = "absolute inset-0 z-10";
    const root = createRoot(host);
    let finished = false;
    const finish = (result: DrawingResult) => {
      if (finished) return;
      finished = true;
      root.unmount();
      host.remove();
      if (request.inline && !isNativeHost() && !request.inline.signal.aborted && document.activeElement === document.body) {
        request.inline.anchor.closest<HTMLElement>(".tiptap")?.focus({ preventScroll: true });
      }
      resolve(result);
    };
    root.render(<PortableDrawing draft={session} request={request} initial={initial} background={background} base={base} recovered={!!retained} finish={finish} />);
  });
}
function PortableDrawing({ draft, request, initial, background, base, recovered, finish }: { draft: ReturnType<typeof openDraft>; request: Request; initial: InkDocument; background?: HTMLImageElement; base: string | null; recovered: boolean; finish: (r: DrawingResult) => void }) {
  const [ink, setInk] = useState(initial);
  const current = useRef(ink); current.current = ink;
  const [error, setError] = useState(""), [saving, setSaving] = useState(false);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const requiresCopy = base !== (request.sourceId ?? null);
  const changed = useRef(recovered);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const inkOnly = !!request.annotationStore;
  const inline = request.inline;
  const tabletAnnotation = !!inline && isNativeHost() && document.documentElement.classList.contains("native-tablet");
  useEffect(() => {
    if (inline) return;
    const previous = document.activeElement;
    const host = dialog.current?.parentElement;
    const siblings = Array.from(document.body.children).filter(el => el !== host && !el.hasAttribute("inert"));
    siblings.forEach(el => el.setAttribute("inert", ""));
    dialog.current?.focus();
    return () => { siblings.forEach(el => el.removeAttribute("inert")); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [inline]);
  const paint = useRef<() => void>(() => {});
  useLayoutEffect(() => { paint.current(); });
  useLayoutEffect(() => {
    if (!inline) return;
    inline.anchor.setAttribute("data-annotating", "");
    if (inkOnly) inline.anchor.setAttribute("data-annotation-ink-only", "");
    else canvas.current?.focus({ preventScroll: true });
    return () => {
      inline.anchor.removeAttribute("data-annotating");
      inline.anchor.removeAttribute("data-annotation-ink-only");
    };
  }, [inline, inkOnly]);

  useEffect(() => {
    const resize = () => paint.current();
    const observer = new ResizeObserver(resize);
    if (canvas.current) observer.observe(canvas.current);
    let resolution: MediaQueryList;
    const monitorResolution = () => {
      resolution?.removeEventListener("change", monitorResolution);
      resolution = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      resolution.addEventListener("change", monitorResolution);
      resize();
    };
    monitorResolution();
    return () => {
      observer.disconnect();
      resolution.removeEventListener("change", monitorResolution);
    };
  }, []);
  const checkpoint = (next: InkDocument) => {
    try {
      if (!draft.checkpoint(background || inkOnly ? imageAnnotationSource(next) : next, base)) {
        setError("Another window changed the local draft. Use Done to save your work.");
        return false;
      }
      setError("");
      return true;
    }
    catch { setError("Local draft storage is full. Keep this window open and use Done to save."); return false; }
  };
  const update = (next: InkDocument) => { current.current = next; setInk(next); changed.current = true; checkpoint(next); };
  const position = (e: PointerEvent) => {
    const rect = canvas.current!.getBoundingClientRect();
    const doc = current.current;
    return {
      x: Math.max(0, Math.min(doc.width, (e.clientX - rect.left) * doc.width / rect.width)),
      y: Math.max(0, Math.min(doc.height, (e.clientY - rect.top) * doc.height / rect.height)),
    };
  };
  const editor = useInkEditor({ ink, current, update, toPoint: position, disabled: saving });
  const { selection, clearSelection, cancel } = editor;
  useEffect(() => {
    const element = canvas.current;
    if (!tabletAnnotation || !element) return;
    // WebKit also reports Pencil contact as a touch. Cancel its scroll gesture
    // while leaving finger scrolling to the worksheet's own scroll container.
    const preventPencilScroll = (event: TouchEvent) => {
      if (editor.busy() || Array.from(event.changedTouches).some(touch => "touchType" in touch && touch.touchType === "stylus")) event.preventDefault();
    };
    element.addEventListener("touchstart", preventPencilScroll, { passive: false });
    element.addEventListener("touchmove", preventPencilScroll, { passive: false });
    return () => {
      element.removeEventListener("touchstart", preventPencilScroll);
      element.removeEventListener("touchmove", preventPencilScroll);
    };
  }, [tabletAnnotation]);
  paint.current = () => {
    const c = canvas.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio;
    const size = inkCanvasSize(ink, rect.width * dpr / ink.width, rect.height * dpr / ink.height);
    if (c.width !== size.width) c.width = size.width;
    if (c.height !== size.height) c.height = size.height;
    if (background || inkOnly) {
      const ctx = c.getContext("2d")!;
      ctx.clearRect(0, 0, c.width, c.height);
      if (background) ctx.drawImage(background, 0, 0, c.width, c.height);
      paintInk(c, ink, false, undefined, { strokes: ink.portable.strokes });
    } else paintInk(c, ink);
    paintLasso(c, editor, p => ({ x: p.x * c.width / ink.width, y: p.y * c.height / ink.height }));
  };
  const close = () => { cancel(); if (changed.current && !checkpoint(current.current)) return; finish({ status: "cancel", hasChanges: changed.current, expectedSourceId: base, asCopy: false }); };
  // A close request can arrive while this canvas is still loading. Preserve
  // the latest sample, including a stroke in progress, before draining writes.
  useLayoutEffect(() => {
    if (saving) return;
    const retainAndClose = () => {
      if (changed.current && !checkpoint(current.current) && !inline?.signal.aborted) return;
      finish({ status: "cancel", hasChanges: changed.current, expectedSourceId: base, asCopy: false });
    };
    const stop = watchWindowClose(retainAndClose);
    const signal = inline?.signal;
    const detach = () => queueMicrotask(retainAndClose);
    if (signal?.aborted) detach();
    else signal?.addEventListener("abort", detach, { once: true });
    return () => { stop(); signal?.removeEventListener("abort", detach); };
  }, [saving, inline]);
  const discard = () => {
    draft.discard();
    finish({ status: "discarded", hasChanges: false, expectedSourceId: base, asCopy: false });
  };
  const save = async (copy: boolean) => {
    if (editor.busy()) return;
    if ((background || inkOnly) && !changed.current) { close(); return; }
    setSaving(true); setError("");
    try {
      const doc = parseInk({ ...current.current, version: 2 });
      if (request.annotationStore) {
        request.annotationStore.save(doc);
        draft.discard();
        finish({ status: "save", expectedSourceId: base, asCopy: false, hasChanges: true });
        return;
      }
      const sourceJson = JSON.stringify(background ? imageAnnotationSource(doc) : doc);
      const source = await call<FileType>("save_file", { moduleId: request.moduleId, bytes: Array.from(new TextEncoder().encode(sourceJson)), mimeType: "application/vnd.memnoter.drawing+json" });
      const png = await new Promise<Blob>((resolve, reject) => previewCanvas(doc, background).toBlob(b => b ? resolve(b) : reject(new Error("Preview failed")), "image/png"));
      const preview = await call<FileType>("save_file", { moduleId: request.moduleId, bytes: Array.from(new Uint8Array(await png.arrayBuffer())), mimeType: "image/png" });
      finish({ status: "save", draftId: draft.receipt(), source, preview,
        width: background?.naturalWidth ?? doc.width, height: background?.naturalHeight ?? doc.height,
        expectedSourceId: base, asCopy: copy && (request.sourceId != null || requiresCopy), hasChanges: changed.current });
    } catch (e) { setError(String(e)); setSaving(false); }
  };
  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if ((e.target as HTMLElement).closest("[data-drawing-popup]")) return;
    if (!inline && e.key === "Tab") {
      const controls = dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)');
      const first = controls?.[0], last = controls?.[controls.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
    }
    if (saving) return;
    if (e.key === "Escape") {
      if (editor.tool === "lasso" && (selection || editor.busy())) { cancel(); clearSelection(); }
      else close();
    }
    if ((e.key === "Delete" || e.key === "Backspace") && editor.deleteSelection()) e.preventDefault();
  };
  const options = <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" />} aria-label={inline ? "Annotation options" : "Drawing options"} disabled={saving}>
      <Ellipsis />
    </DropdownMenuTrigger>
    <DropdownMenuContent container={dialog} align="end" className="w-max" data-drawing-popup>
      <Menu.CheckboxItem role="switch" aria-label="Touch drawing" checked={editor.touch} onCheckedChange={editor.setTouch} closeOnClick
        className="flex cursor-default items-center justify-between gap-3 rounded-md px-1.5 py-1 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground">
        Touch drawing
        <Menu.CheckboxItemIndicator><Check className="size-4" /></Menu.CheckboxItemIndicator>
      </Menu.CheckboxItem>
      {!background && !inkOnly && <DropdownMenuRadioGroup aria-label="Paper style" value={ink.paperStyle}>
        <Menu.GroupLabel className="px-1.5 py-1 text-xs text-muted-foreground">Paper style</Menu.GroupLabel>
        {(Object.keys(PAPER_STYLES) as PaperStyle[]).map(style => (
          <DropdownMenuRadioItem key={style} value={style} onClick={() => {
            if (style !== ink.paperStyle) editor.edit({ ...ink, paperStyle: style });
          }}>{PAPER_STYLES[style]}</DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>}
      {!inkOnly && (!background || request.sourceId) && <DropdownMenuItem onClick={() => void save(true)}>Save a copy</DropdownMenuItem>}
      {changed.current && <><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onClick={() => setConfirmingDiscard(true)}>Discard local changes</DropdownMenuItem></>}
    </DropdownMenuContent>
  </DropdownMenu>;
  const discardDialog = <AlertDialog.Root open={confirmingDiscard} onOpenChange={setConfirmingDiscard}>
    <AlertDialog.Portal container={dialog}>
      <DialogOverlay />
      <AlertDialog.Popup data-drawing-popup className={`fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm overflow-y-auto -translate-x-1/2 -translate-y-1/2 gap-4 ${surfaceClass} p-4 text-sm outline-none`}>
        <DialogHeader>
          <AlertDialog.Title className="text-base font-medium">Discard local changes?</AlertDialog.Title>
          <AlertDialog.Description className="text-muted-foreground">{background || inkOnly ? "Your last saved annotation is kept." : "This removes the local draft and returns to the note. The drawing saved in the note is kept."}</AlertDialog.Description>
        </DialogHeader>
        <DialogFooter>
          <AlertDialog.Close render={<Button variant="ghost" />}>Cancel</AlertDialog.Close>
          <Button variant="destructive" onClick={discard}>Discard local changes</Button>
        </DialogFooter>
      </AlertDialog.Popup>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
  const done = <Button size="sm" disabled={saving} onClick={() => void save(requiresCopy)}>{requiresCopy ? "Save a copy" : "Done"}</Button>;
  const canvasElement = <canvas ref={canvas} aria-label={inline ? "Image annotation canvas" : "Drawing paper"}
    tabIndex={inline ? 0 : undefined}
    className={inline ? "block size-full cursor-crosshair outline-none" : "mx-auto block bg-white"}
    style={inline ? { touchAction: editor.touch ? "none" : "pan-y" }
      : { width: "min(100%, 1024px)", aspectRatio: `${ink.width} / ${ink.height}`, height: "auto", touchAction: editor.touch ? "none" : "pan-y" }}
    onPointerEnter={e => { if (!tabletAnnotation && e.pointerType === "pen") e.currentTarget.style.touchAction = "none"; }}
    {...editor.pointer}
    onPointerDown={e => {
      editor.pointer.onPointerDown(e);
      if (!inkOnly && editor.busy()) (inline ? e.currentTarget : dialog.current)?.focus({ preventScroll: true });
    }} />;
  if (inline) return <>
    <div className="size-full" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()} onKeyDown={onKeyDown}>
      {canvasElement}
    </div>
    {createPortal(<div ref={dialog} aria-label="Image annotation" role="group"
      className="image-annotation-controls fixed bottom-4 left-1/2 z-[100] max-w-[calc(100%-1rem)] -translate-x-1/2" onKeyDown={onKeyDown}>
      {(error || requiresCopy) && <p role={error ? "alert" : "status"} className={`mb-2 rounded-md ${surfaceClass} px-3 py-1.5 text-sm`}>{error || "This annotation changed elsewhere."}</p>}
      <InkToolbar editor={editor} container={dialog} annotationActions={<>
        {options}
        <Button variant="ghost" size="sm" disabled={saving} onClick={close}>Close</Button>
        {done}
      </>} />
      {discardDialog}
    </div>, document.body)}
  </>;
  return <div ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Drawing editor" className="fixed inset-0 z-[100] flex flex-col bg-background text-foreground" onPointerDownCapture={e => {
    if (selection && e.target !== canvas.current && !editor.busy()) clearSelection();
  }} onKeyDown={onKeyDown}>
    <header className={`min-h-12 shrink-0 items-center gap-x-2 gap-y-1 px-3 py-1 ${requiresCopy ? "grid grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:flex" : "flex"}`}>
      <Button variant="ghost" size="sm" disabled={saving} onClick={close}>Close</Button>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-sm font-medium">{request.displayLabel ? `Question ${request.displayLabel}` : "Drawing"}</span>
        {requiresCopy ? <span className="text-xs text-muted-foreground">This drawing changed elsewhere.</span>
          : recovered && <span className="text-xs text-muted-foreground">Recovered local draft</span>}
      </div>
      {requiresCopy && <Button variant="ghost" size="sm" className="col-span-full row-start-2 justify-self-end text-destructive hover:text-destructive" disabled={saving} onClick={() => setConfirmingDiscard(true)}>Discard local changes</Button>}
      {options}
      {done}
    </header>
    {discardDialog}
    <div className="relative flex-1 overflow-auto bg-muted p-4 pb-20">
      {error && <p role="alert" className={`sticky top-0 z-10 mx-auto mb-3 w-fit max-w-full wrap-anywhere ${surfaceClass} px-3 py-1.5 text-sm text-destructive`}>{error}</p>}
      {canvasElement}
      <Button className="mx-auto mt-3 block" variant="ghost" disabled={ink.height >= 8192 || saving} onClick={() => editor.edit({ ...ink, height: ink.height + 1440 })}>Add paper</Button>
    </div>
    <InkToolbar editor={editor} container={dialog} />
  </div>;
}
