// Edits `.memink` handwriting documents and whiteboards on desktop: on the Mac
// in the native PencilKit canvas that note drawings use, elsewhere with the
// portable ink tools. See lib/handwriting-archive.ts
// for the file format and how it stays readable on released iPad builds.
import { ArrowLeft, Ellipsis } from "lucide-react";
import { Menu } from "@base-ui/react/menu";
import { useNavigate } from "@tanstack/react-router";
import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentProps } from "react";
import { PDF_TOOLBAR_ID } from "./pdf-header-actions";
import type { PdfViewer } from "./pdf-viewer";
import { InkToolbar, paintLasso, useInkEditor } from "./ink-editor";
import { Button } from "./ui/button";
import { ToolButton } from "./ui/tool-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { call, capabilities, isTauri } from "@/lib/backend";
import { fromBase64, toBase64 } from "@/lib/base64";
import { documentDisplayName } from "@/lib/document-kinds";
import { addDocumentBytes } from "@/lib/documents";
import { decodeHandwriting, encodeHandwriting, MAX_PREVIEW_BYTES, type HandwritingFile, type HandwritingViewport } from "@/lib/handwriting-archive";
import { inkBounds, paintInk, type InkCrop, type InkDocument, type InkPosition, type PaperStyle, type PortableInk } from "@/lib/portable-ink";
import { IS_MAC } from "@/lib/platform";
import { useNativeHistory } from "@/lib/native-history";
import { openDocumentSession } from "@/lib/document-session";

const PAGE_WIDTH = 1024;
const MIN_ZOOM = .1, MAX_ZOOM = 4;
const LIMIT = 900_000;
const PAPER_STYLES = { blank: "Blank", lined: "Lined", grid: "Grid" } as const;
type Picture = { bitmap: ImageBitmap; x: number; y: number; width: number; height: number };
type Editable = {
  revision: number;
  file: HandwritingFile;
  ink: InkDocument;
  /** The board's images, in paper (PencilKit) coordinates. */
  pictures: Picture[];
  /** What the canvas shows now; it saves through `save`. */
  live: { ink: InkDocument; viewport: () => HandwritingViewport | null; native?: { data: Uint8Array; portable: PortableInk | null } };
  save: () => Promise<ArrayBuffer>;
};
type Model = Editable | { revision: number; readOnly: string; preview: string | null } | { revision: number; error: string };

// PencilKit converts on the Mac, so its saves stay readable by released iPads.
const nativeConversion = () => IS_MAC && isTauri();
// Unbundled dev builds can't run PencilKit, so they edit in the web view.
let nativeCanvas = IS_MAC && isTauri();

async function openModel(bytes: Uint8Array, revision: number): Promise<Model> {
  const file = await decodeHandwriting(bytes);
  let portable = file.portable;
  if (!portable && nativeConversion()) {
    portable = (await call<{ portable: PortableInk | null }>("convert_ink", { mode: "portable", nativeData: toBase64(file.native) })).portable;
  }
  if (!portable) {
    // Without PencilKit, only the iPad can read ink saved before portable copies.
    const preview = file.preview.length ? URL.createObjectURL(new Blob([file.preview as BlobPart], { type: "image/png" })) : null;
    return { revision, preview, readOnly: "Open and save this handwriting on an updated iPad to edit it here." };
  }
  const pictures = (await Promise.all(file.images.map(async image => {
    try {
      const bitmap = await createImageBitmap(new Blob([image.bytes as BlobPart]));
      return { bitmap, x: image.frame.x - file.origin.x, y: image.frame.y - file.origin.y, width: image.frame.width, height: image.frame.height };
    } catch { return null; }
  }))).filter(picture => picture !== null);
  const ink: InkDocument = { version: 2, nativeData: toBase64(file.native), width: PAGE_WIDTH, height: 1440, paperStyle: file.paper, portable: { version: 2, strokes: portable.strokes } };
  const live: Editable["live"] = { ink, viewport: () => null };
  const save = async () => (await serialize(file, live.ink, pictures, live.viewport(), live.native)).buffer as ArrayBuffer;
  return { revision, file, ink, pictures, live, save };
}

function contentBounds(ink: InkDocument, pictures: Picture[]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const stroke of ink.portable.strokes) {
    const b = inkBounds(stroke);
    minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY); maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
  }
  for (const p of pictures) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x + p.width); maxY = Math.max(maxY, p.y + p.height);
  }
  return minX <= maxX ? { minX, minY, maxX, maxY } : null;
}

const underlay = (pictures: Picture[]) => (ctx: CanvasRenderingContext2D) => {
  for (const p of pictures) ctx.drawImage(p.bitmap, p.x, p.y, p.width, p.height);
};

/** The Files thumbnail: like the iPad's, the content with a 10% margin, 176 px on its long side. */
async function previewPng(ink: InkDocument, pictures: Picture[]) {
  const bounds = contentBounds(ink, pictures);
  if (!bounds) return new Uint8Array();
  const width = Math.min(12_000, bounds.maxX - bounds.minX), height = Math.min(12_000, bounds.maxY - bounds.minY);
  const margin = Math.max(2, Math.max(width, height) * .1);
  const crop: InkCrop = { left: (bounds.minX + bounds.maxX) / 2 - width / 2 - margin, top: (bounds.minY + bounds.maxY) / 2 - height / 2 - margin,
    width: width + 2 * margin, height: height + 2 * margin, unbounded: true };
  const scale = 176 / Math.max(crop.width!, crop.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(crop.width! * scale)); canvas.height = Math.max(1, Math.round(crop.height * scale));
  paintInk(canvas, ink, false, crop, { underlay: underlay(pictures) });
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  const bytes = blob ? new Uint8Array(await blob.arrayBuffer()) : new Uint8Array();
  return bytes.length <= MAX_PREVIEW_BYTES ? bytes : new Uint8Array();
}

async function serialize(file: HandwritingFile, ink: InkDocument, pictures: Picture[], viewport: HandwritingViewport | null,
  native?: { data: Uint8Array; portable: PortableInk | null }) {
  const portable: PortableInk = { version: 2, strokes: ink.portable.strokes };
  const preview = await previewPng(ink, pictures);
  const base = { ...file, paper: ink.paperStyle, viewport: viewport ?? file.viewport, preview };
  // The Mac canvas edited PencilKit ink directly.
  if (native) return await encodeHandwriting({ ...base, native: native.data, portable: native.portable }, "native");
  if (nativeConversion()) {
    try {
      // The portable strokes refer to the basis this file was opened with.
      const converted = await call<{ nativeData: string; portable: PortableInk | null }>("convert_ink", { mode: "native", nativeData: toBase64(file.native), portable });
      return await encodeHandwriting({ ...base, native: fromBase64(converted.nativeData), portable: converted.portable }, "native");
    } catch (error) {
      // Still save the ink; only newer builds can open this copy.
      console.error("PencilKit conversion failed; saving portable ink", error);
    }
  }
  return await encodeHandwriting({ ...base, portable }, "portable");
}

/** A new, empty document, as the iPad creates one. */
export async function blankHandwriting(layout: HandwritingFile["layout"]) {
  const file: HandwritingFile = { version: 1, layout, paper: "blank", origin: { x: 0, y: 0 }, viewport: null, preview: new Uint8Array(),
    imageSection: new Uint8Array(), images: [], native: new Uint8Array(), portable: null };
  const ink: InkDocument = { version: 2, nativeData: "", width: PAGE_WIDTH, height: 1440, paperStyle: "blank", portable: { version: 2, strokes: [] } };
  return await serialize(file, ink, [], null);
}

const viewportKey = (id: string) => `handwriting-viewport:${id}`;
function storedViewport(id: string): HandwritingViewport | null {
  try {
    const value = JSON.parse(localStorage.getItem(viewportKey(id)) ?? "null") as Partial<HandwritingViewport> | null;
    return value && [value.x, value.y, value.zoom].every(n => typeof n === "number" && Number.isFinite(n)) && value.zoom! > 0 ? value as HandwritingViewport : null;
  } catch { return null; }
}

export function HandwritingDocument({ doc, leading, trailing, fullscreen = false }: ComponentProps<typeof PdfViewer>) {
  const navigate = useNavigate();
  const [session] = useState(() => openDocumentSession(doc));
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [model, setModel] = useState<Model>();
  const [header, setHeader] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHeader(fullscreen ? document.getElementById(PDF_TOOLBAR_ID) : null); }, [fullscreen]);
  useEffect(() => { void session.refresh(doc); }, [session, doc.id, doc.contentId, doc.available]);
  useEffect(() => {
    const { bytes, revision } = session.getSnapshot();
    if (!bytes) return;
    let live = true, opened: Model | undefined;
    void openModel(bytes, revision).catch(error => ({ revision, error: error instanceof Error ? error.message : String(error) }))
      .then(next => { opened = next; if (live) setModel(next); else release(next); });
    return () => { live = false; if (opened) release(opened); };
  }, [session, snapshot.revision]);
  const active = model?.revision === snapshot.revision ? model : undefined;
  const editable = active && "file" in active ? active : undefined;
  // Claim the session so its saves serialize this model's canvas.
  const [owner, setOwner] = useState<Editable>();
  useLayoutEffect(() => {
    if (!editable) return;
    let live = true, claimed = false, waiting: Promise<boolean> | null = null;
    const claim = () => {
      if (!live || claimed) return;
      claimed = session.attach(editable.save, () => false, session.getSnapshot().bytes);
      if (claimed) setOwner(editable);
      else if (session.saving && waiting !== session.saving) { waiting = session.saving; void waiting.finally(claim); }
    };
    claim();
    const remove = session.subscribe(claim);
    return () => { live = false; remove(); if (claimed) void session.detach(editable.save, () => editable.save); };
  }, [editable, session]);
  useEffect(() => {
    const flush = () => { void session.flush(true); };
    const hide = () => { if (document.hidden) flush(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", flush);
    return () => { document.removeEventListener("visibilitychange", hide); window.removeEventListener("pagehide", flush); };
  }, [session]);
  const name = documentDisplayName(doc.name);
  const [nativeMac, setNativeMac] = useState(nativeCanvas);
  const [options, setOptions] = useState<HTMLDivElement | null>(null);
  const controls = <><div ref={setOptions} className="contents" />{trailing}</>;
  const problem = snapshot.error ?? (active && "error" in active ? active.error : null);
  return <div data-handwriting-document className="relative flex h-full min-h-0 flex-col">
    {fullscreen && header ? createPortal(controls, header) : <header className="flex min-h-10 shrink-0 items-center gap-2 px-3">
      {leading ?? <><ToolButton label="Back to files" onClick={() => { void navigate({ to: "/files" }); }}><ArrowLeft /></ToolButton>
        <span className="min-w-0 truncate text-sm">{name}</span></>}
      <span className="flex-1" />
      {controls}
    </header>}
    {problem && <p role="alert" className="shrink-0 px-3 py-1 text-sm text-destructive [overflow-wrap:anywhere]">{problem}</p>}
    {snapshot.error && <Button className="self-start" variant="ghost" size="sm" onClick={() => {
      if (editable) void session.flush(true);
      else void session.refresh(doc);
    }}>Retry</Button>}
    {!active && !problem && <p role="status" className="p-8 text-center text-sm text-muted-foreground">Opening handwriting…</p>}
    {active && "readOnly" in active && <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
      {active.preview && <img src={active.preview} alt="" className="max-h-44 rounded-md bg-white shadow-sm" />}
      {active.readOnly}
    </div>}
    {editable && nativeMac && <NativeHandwriting model={editable} session={session} doc={doc} owner={owner === editable && !snapshot.downloading}
      onUnavailable={() => { nativeCanvas = false; setNativeMac(false); }} />}
    {editable && !nativeMac && <HandwritingCanvas key={editable.revision} model={editable} session={session} docId={doc.id}
      editable={!snapshot.downloading} owner={owner === editable} options={options} />}
  </div>;
}

/** Opens the document in the Mac's native canvas, and saves what it returns. */
function NativeHandwriting({ model, session, doc, owner, onUnavailable }: {
  model: Editable; session: Session; doc: ComponentProps<typeof PdfViewer>["doc"]; owner: boolean; onUnavailable: () => void;
}) {
  const { file } = model;
  const board = file.layout === "whiteboard";
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const opened = useRef(false);
  useEffect(() => {
    if (!file.preview.length) return;
    const url = URL.createObjectURL(new Blob([file.preview as BlobPart], { type: "image/png" }));
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const edit = async () => {
    setBusy(true);
    try {
      // The canvas works in ink coordinates; the file stores the board's in the world.
      const saved = storedViewport(doc.id) ?? file.viewport;
      const viewport = saved && (board ? { x: saved.x - file.origin.x, y: saved.y - file.origin.y, zoom: saved.zoom } : { x: 0, y: Math.max(0, saved.y), zoom: 1 });
      const result = await call<{ status: string; asCopy?: boolean; nativeData?: string; portable?: PortableInk | null; paperStyle?: PaperStyle;
        viewport?: HandwritingViewport | null }>("edit_handwriting", { fileId: doc.id, revision: doc.contentId, handwriting: {
          nativeData: toBase64(file.native), layout: file.layout, paper: model.live.ink.paperStyle, viewport,
          pictures: file.images.map(image => ({ data: toBase64(image.bytes), x: image.frame.x - file.origin.x, y: image.frame.y - file.origin.y,
            width: image.frame.width, height: image.frame.height })) } });
      if (result.status === "unsupported") { onUnavailable(); return; }
      if (result.viewport) {
        const view = board ? { x: result.viewport.x + file.origin.x, y: result.viewport.y + file.origin.y, zoom: result.viewport.zoom } : result.viewport;
        model.live.viewport = () => view;
        try { localStorage.setItem(viewportKey(doc.id), JSON.stringify(view)); } catch { /* Full storage only loses the view. */ }
      }
      if (result.status !== "save" || result.nativeData === undefined) return;
      const portable = result.portable ? { version: 2 as const, strokes: result.portable.strokes } : null;
      const ink: InkDocument = { ...model.live.ink, nativeData: result.nativeData, paperStyle: result.paperStyle ?? model.live.ink.paperStyle,
        portable: portable ?? { version: 2, strokes: [] } };
      const native = { data: fromBase64(result.nativeData), portable };
      if (result.asCopy) {
        // The document changed elsewhere since this Mac's draft: keep both.
        const bytes = await serialize(file, ink, model.pictures, model.live.viewport(), native);
        await addDocumentBytes({ moduleId: doc.moduleId, name: `${documentDisplayName(doc.name)} (Mac copy).memink`, bytes: Array.from(bytes) });
      } else {
        model.live.ink = ink; model.live.native = native;
        session.change(model.save);
        await session.flush(true);
        if (session.getSnapshot().error) return;
      }
      await call("handwriting_committed", { fileId: doc.id });
    } catch (error) {
      console.error("The Mac canvas could not edit this handwriting", error);
    } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!owner || opened.current) return;
    opened.current = true;
    void edit();
  });
  return <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground">
    {preview && <img src={preview} alt="" className="max-h-44 rounded-md bg-white shadow-sm" />}
    <Button variant="outline" size="sm" disabled={!owner || busy} onClick={() => { void edit(); }}>{busy ? "Editing…" : "Edit"}</Button>
  </div>;
}

// A save retried after the view closes still draws the images, so leave them to GC.
function release(model: Model) {
  if ("preview" in model && model.preview) URL.revokeObjectURL(model.preview);
}

type Session = ReturnType<typeof openDocumentSession>;
type View = { x: number; y: number; zoom: number };

function HandwritingCanvas({ model, session, docId, editable, owner, options }: {
  model: Editable; session: Session; docId: string; editable: boolean; owner: boolean; options: HTMLElement | null;
}) {
  const { file, pictures } = model;
  const board = file.layout === "whiteboard";
  const [ink, setInk] = useState(model.ink);
  const current = useRef(ink); current.current = ink;
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  // Paper coordinates: a board's view centre, or the top of a page's view.
  const [view, setView] = useState<View>(() => {
    const saved = storedViewport(docId) ?? file.viewport;
    if (board) return saved ? { x: saved.x - file.origin.x, y: saved.y - file.origin.y, zoom: Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, saved.zoom)) } : { x: -file.origin.x, y: -file.origin.y, zoom: 1 };
    return { x: 0, y: Math.max(0, saved?.y ?? 0), zoom: 1 };
  });
  const viewRef = useRef(view); viewRef.current = view;
  const viewport = (): HandwritingViewport => board
    ? { x: viewRef.current.x + file.origin.x, y: viewRef.current.y + file.origin.y, zoom: viewRef.current.zoom }
    : { x: 0, y: viewRef.current.y, zoom: 1 };

  // A page fits the pane up to its natural width.
  const scale = board ? view.zoom : Math.min(1, Math.max(.25, (size.width - 32) / PAGE_WIDTH));
  const bounds = contentBounds(ink, pictures);
  const pageHeight = Math.max(1440, (bounds?.maxY ?? 0) + 900, view.y + size.height / scale);

  model.live.viewport = viewport;

  const update = (next: InkDocument) => {
    current.current = next; setInk(next);
    model.live.ink = next;
    session.change(model.save);
  };
  const toPoint = (e: PointerEvent): InkPosition => {
    if (board) {
      const rect = canvas.current!.getBoundingClientRect(), v = viewRef.current;
      const clamp = (n: number) => Math.max(-LIMIT, Math.min(LIMIT, n));
      return { x: clamp(v.x + (e.clientX - rect.left - rect.width / 2) / v.zoom), y: clamp(v.y + (e.clientY - rect.top - rect.height / 2) / v.zoom) };
    }
    const rect = page.current!.getBoundingClientRect();
    return { x: Math.max(0, Math.min(PAGE_WIDTH, (e.clientX - rect.left) / scale)), y: Math.max(0, Math.min(LIMIT, (e.clientY - rect.top) / scale)) };
  };
  const writable = editable && owner;
  const editor = useInkEditor({ ink, current, update, toPoint, disabled: !writable });
  useNativeHistory({
    enabled: () => !!root.current?.contains(document.activeElement),
    undo: editor.undo, redo: editor.redo,
  }, writable ? docId : null);

  // Painting. Committed ink is cached, so a stroke in progress repaints only itself.
  const cache = useRef<{ canvas: HTMLCanvasElement; key: string; strokes: unknown } | null>(null);
  const crop = (): InkCrop => {
    const v = viewRef.current;
    if (board) return { left: v.x - size.width / 2 / v.zoom, top: v.y - size.height / 2 / v.zoom, width: size.width / v.zoom, height: size.height / v.zoom, unbounded: true };
    return { left: 0, width: PAGE_WIDTH, top: v.y, height: canvas.current!.clientHeight / scale };
  };
  const paint = () => {
    const c = canvas.current;
    if (!c || !c.clientWidth || !c.clientHeight) return;
    const dpr = window.devicePixelRatio;
    const width = Math.round(c.clientWidth * dpr), height = Math.round(c.clientHeight * dpr);
    if (c.width !== width) c.width = width;
    if (c.height !== height) c.height = height;
    const area = crop();
    const live = editor.liveStroke(), before = editor.gestureBase();
    const committed = live && before ? before.portable.strokes : ink.portable.strokes;
    const key = `${width}x${height}|${area.left}|${area.top}|${area.width}|${area.height}|${ink.paperStyle}`;
    let base = cache.current;
    if (!base || base.key !== key || base.strokes !== committed) {
      base = cache.current = { canvas: base?.canvas ?? document.createElement("canvas"), key, strokes: committed };
      base.canvas.width = width; base.canvas.height = height;
      paintInk(base.canvas, { ...ink, portable: { ...ink.portable, strokes: committed } }, false, area, { underlay: underlay(pictures) });
    }
    const ctx = c.getContext("2d")!;
    ctx.globalAlpha = 1;
    ctx.drawImage(base.canvas, 0, 0);
    if (live) paintInk(c, ink, false, area, { strokes: [live] });
    const sx = width / area.width!, sy = height / area.height;
    paintLasso(c, editor, p => ({ x: (p.x - area.left!) * sx, y: (p.y - area.top) * sy }));
  };
  const painter = useRef(paint); painter.current = paint;
  const frame = useRef(0);
  useEffect(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => painter.current());
  });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useLayoutEffect(() => {
    const target = board ? canvas.current : scroller.current;
    if (!target) return;
    const observer = new ResizeObserver(() => setSize({ width: target.clientWidth, height: target.clientHeight }));
    observer.observe(target);
    return () => observer.disconnect();
  }, [board]);
  // Restore a page's reading position once its height is known.
  const restored = useRef(board);
  useLayoutEffect(() => {
    if (restored.current || !size.height || !scroller.current) return;
    restored.current = true;
    scroller.current.scrollTop = view.y * scale;
  }, [size.height]);
  useEffect(() => {
    const timer = setTimeout(() => {
      try { localStorage.setItem(viewportKey(docId), JSON.stringify(viewport())); } catch { /* Full storage only loses the view. */ }
    }, 400);
    return () => clearTimeout(timer);
  }, [view]);

  // A board pans with two-finger scrolling and zooms with a pinch or Ctrl-scroll.
  const zoomAt = (factor: number, clientX: number, clientY: number) => {
    const rect = canvas.current!.getBoundingClientRect();
    setView(v => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.zoom * factor));
      const dx = clientX - rect.left - rect.width / 2, dy = clientY - rect.top - rect.height / 2;
      return { zoom, x: v.x + dx / v.zoom - dx / zoom, y: v.y + dy / v.zoom - dy / zoom };
    });
  };
  useEffect(() => {
    const target = canvas.current;
    if (!board || !target) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? target.clientHeight : 1;
      if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * unit * .01), e.clientX, e.clientY);
      else setView(v => ({ ...v, x: v.x + e.deltaX * unit / v.zoom, y: v.y + e.deltaY * unit / v.zoom }));
    };
    // WebKit reports a trackpad pinch as gesture events.
    let gestureScale = 1;
    const gestureStart = (e: Event) => { e.preventDefault(); gestureScale = 1; };
    const gestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      zoomAt(g.scale / gestureScale, g.clientX, g.clientY);
      gestureScale = g.scale;
    };
    target.addEventListener("wheel", wheel, { passive: false });
    target.addEventListener("gesturestart", gestureStart);
    target.addEventListener("gesturechange", gestureChange);
    return () => {
      target.removeEventListener("wheel", wheel);
      target.removeEventListener("gesturestart", gestureStart);
      target.removeEventListener("gesturechange", gestureChange);
    };
  }, [board]);
  // Drag with the middle button, Space held or a finger to pan a board.
  const pan = useRef<{ id: number; x: number; y: number } | null>(null);
  const space = useRef(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.code === "Space" && root.current?.contains(document.activeElement)) space.current = true; };
    const up = (e: KeyboardEvent) => { if (e.code === "Space") space.current = false; };
    window.addEventListener("keydown", down); window.addEventListener("keyup", up);
    return () => { window.removeEventListener("keydown", down); window.removeEventListener("keyup", up); };
  }, []);

  const surface = <canvas ref={canvas} aria-label={board ? "Whiteboard" : "Handwriting page"}
    className={board ? "absolute inset-0 size-full bg-white" : "sticky top-0 block w-full bg-white"}
    style={{ ...(board ? {} : { height: Math.min(size.height || 1, pageHeight * scale) }), touchAction: board || editor.touch ? "none" : "pan-y" }}
    {...editor.pointer}
    onPointerDown={e => {
      root.current?.focus({ preventScroll: true });
      if (board && (e.button === 1 || (e.button === 0 && space.current) || !editor.drawsWith(e))) {
        e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
        pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        return;
      }
      editor.pointer.onPointerDown(e);
    }}
    onPointerMove={e => {
      const p = pan.current;
      if (p?.id === e.pointerId) {
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        pan.current = { ...p, x: e.clientX, y: e.clientY };
        setView(v => ({ ...v, x: v.x - dx / v.zoom, y: v.y - dy / v.zoom }));
        return;
      }
      editor.pointer.onPointerMove(e);
    }}
    onPointerUp={e => { if (pan.current?.id === e.pointerId) { pan.current = null; return; } editor.pointer.onPointerUp(e); }}
    onPointerCancel={e => { if (pan.current?.id === e.pointerId) { pan.current = null; return; } editor.pointer.onPointerCancel(e); }} />;

  return <div ref={root} tabIndex={-1} className="relative flex min-h-0 flex-1 flex-col outline-none" onPointerDownCapture={e => {
    if (editor.selection && e.target !== canvas.current && !editor.busy()) editor.clearSelection();
  }} onKeyDown={e => {
    if ((e.target as HTMLElement).closest("[data-drawing-popup]")) return;
    if (e.key === "Escape" && editor.tool === "lasso") { editor.cancel(); editor.clearSelection(); }
    if ((e.key === "Delete" || e.key === "Backspace") && writable && editor.deleteSelection()) e.preventDefault();
    // The Mac menu routes Undo and Redo through useNativeHistory.
    if (!capabilities.nativeHistory && (e.ctrlKey || e.metaKey) && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "z" && !e.shiftKey) { e.preventDefault(); editor.undo(); }
      else if ((key === "z" && e.shiftKey) || key === "y") { e.preventDefault(); editor.redo(); }
    }
  }}>
    {options && createPortal(<DropdownMenu>
      <DropdownMenuTrigger render={<ToolButton label="Handwriting options" />} disabled={!writable}><Ellipsis /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max">
        <Menu.CheckboxItem role="switch" aria-label="Touch drawing" checked={editor.touch} onCheckedChange={editor.setTouch} closeOnClick
          className="flex cursor-default items-center justify-between gap-3 rounded-md px-1.5 py-1 text-sm outline-none select-none focus:bg-accent focus:text-accent-foreground">
          Touch drawing
        </Menu.CheckboxItem>
        <DropdownMenuRadioGroup aria-label="Paper style" value={ink.paperStyle}>
          <Menu.GroupLabel className="px-1.5 py-1 text-xs text-muted-foreground">Paper style</Menu.GroupLabel>
          {(Object.keys(PAPER_STYLES) as PaperStyle[]).map(style => (
            <DropdownMenuRadioItem key={style} value={style} onClick={() => {
              if (style !== ink.paperStyle) editor.edit({ ...current.current, paperStyle: style });
            }}>{PAPER_STYLES[style]}</DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>, options)}
    {board
      ? <div className="relative min-h-0 flex-1 overflow-hidden">{surface}</div>
      : <div ref={scroller} className="min-h-0 flex-1 overflow-auto bg-muted" onScroll={e => {
          const top = e.currentTarget.scrollTop / scale;
          setView(v => v.y === top ? v : { ...v, y: top });
        }}>
          <div ref={page} className="relative mx-auto" style={{ width: PAGE_WIDTH * scale, height: pageHeight * scale }}>{surface}</div>
        </div>}
    {!editable && <p role="status" className="absolute top-2 left-1/2 -translate-x-1/2 text-xs text-muted-foreground">Updating…</p>}
    {editable && !owner && <p role="status" className="absolute top-2 left-1/2 -translate-x-1/2 text-xs text-muted-foreground">Open for editing in another pane</p>}
    <InkToolbar editor={editor} container={root} />
  </div>;
}
