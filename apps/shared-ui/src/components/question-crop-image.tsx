import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Pencil } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { useDarkTheme } from "@/hooks/use-dark-theme";
import { appStore } from "@/lib/store";
import { call } from "@/lib/backend";
import { editorHost } from "@/lib/editor-host";
import { adaptedUrl, cachedAdaptedUrl } from "@/lib/image-adapt";
import { useSyncedImageUrl } from "@/lib/synced-image";
import { questionCropClass } from "./question-reading-layout";
import { imageAnnotationSource, inkCanvasSize, paintInk, parseImageAnnotation, type InkDocument } from "@/lib/portable-ink";
import { assertWritable, writeOperation } from "@/lib/write-lifecycle";
import { Button } from "./ui/button";

const Paper = createContext<{ moduleId: string; dark: boolean } | null>(null);

export function QuestionSheet({ moduleId, children, ...props }: ComponentProps<"section"> & { moduleId: string }) {
  const adapt = useSelector(appStore, state => state.autoCorrectPastedImages);
  const dark = useDarkTheme();
  return <Paper.Provider value={adapt ? { moduleId, dark } : null}>
    <section {...props} data-adaptive={adapt || undefined}>{children}</section>
  </Paper.Provider>;
}

type CropProps = {
  assetId: string;
  alt: string;
  seam?: string;
  onLoad?: (image: HTMLImageElement) => void;
  as?: "figure" | "div";
  annotation?: { moduleId: string; key: string; editable: boolean };
};

export function QuestionCropImage({ pixelSize: [width, height], ...props }: CropProps & { pixelSize: [number, number] }) {
  const placeholder = useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = useState(false);
  useEffect(() => {
    const element = placeholder.current;
    if (!element) return;
    // The note pane clips the window viewport before its margin is applied.
    // Observe the pane itself so the next crops load before they scroll in.
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      setNearby(true);
    }, { root: editorHost.scrollContainer(element), rootMargin: "1000px 0px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Reserve the exact crop geometry before requesting a file from the backend.
  const space = <div ref={placeholder} className="question-sheet-crop max-w-full" style={{ width }}>
    <div style={{ aspectRatio: `${width} / ${height}`, marginTop: props.seam }} />
  </div>;
  return nearby || !width || !height ? <NearbyCrop {...props} space={space} /> : space;
}

function NearbyCrop({ assetId, alt, seam, onLoad, as: Container = "div", annotation, space }: CropProps & { space: React.ReactNode }) {
  const [failed, setFailed] = useState(false);
  const image = useSyncedImageUrl("bank-image", assetId);
  const paper = useContext(Paper);
  const moduleId = paper?.moduleId;
  const dark = paper?.dark;

  const [, refresh] = useState(0);
  const key = `question:${assetId}`;
  const adapted = dark === undefined ? undefined : cachedAdaptedUrl(key, dark);
  useEffect(() => {
    const src = image.data;
    if (!src || !moduleId || dark === undefined) return;
    let disposed = false;
    const lease = adaptedUrl(key, dark, async () => {
      // Use the resolved asset directly instead of serializing every byte as
      // JSON. Some webviews only support their file scheme in an img tag.
      try {
        const response = await fetch(src);
        if (response.ok) return await response.blob();
      } catch { /* Fall back to the native reader. */ }
      const file = await call<{ bytes: number[]; file_type: string }>("read_file", { moduleId, fileId: assetId });
      return new Blob([new Uint8Array(file.bytes)], { type: file.file_type });
    });
    void lease.url.then(() => { if (!disposed) refresh(value => value + 1); }, () => {
      // Keep the original on white paper if conversion fails.
    });
    return () => { disposed = true; lease.release(); };
  }, [assetId, key, image.data, moduleId, dark]);
  if (failed || image.isError) return <p role="alert" className="question-sheet-note">Question crop unavailable on this device.</p>;
  if (!image.data) return space;
  const crop = <img decoding="async" src={adapted ?? image.data} alt={alt} className={questionCropClass}
    style={{ marginTop: annotation ? undefined : seam, backgroundColor: adapted ? undefined : "white" }}
    onLoad={event => onLoad?.(event.currentTarget)} onError={() => setFailed(true)} />;
  return <Container className={Container === "figure" ? "question-sheet-crop w-fit max-w-full" : "question-sheet-crop"}>
    {annotation ? <AnnotatedCrop owner={annotation} alt={alt} seam={seam}>{crop}</AnnotatedCrop> : crop}
  </Container>;
}

function AnnotatedCrop({ owner, alt, seam, children }: { owner: NonNullable<CropProps["annotation"]>; alt: string; seam?: string; children: ReactNode }) {
  const storageKey = `worksheet-question-annotation:${owner.key}`;
  const load = () => {
    const saved = localStorage.getItem(storageKey);
    return saved ? parseImageAnnotation(JSON.parse(saved)) : null;
  };
  const [ink, setInk] = useState<InkDocument | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  const session = useRef<AbortController | null>(null);
  useEffect(() => {
    try { setInk(load()); } catch { setError("Could not read this question’s annotation."); }
    return () => session.current?.abort();
  }, [storageKey]);
  useEffect(() => {
    if (!owner.editable) session.current?.abort();
  }, [owner.editable]);
  useLayoutEffect(() => {
    const canvas = overlay.current;
    if (!canvas || !ink) return;
    const paint = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const dpr = window.devicePixelRatio;
      const size = inkCanvasSize(ink, box.width * dpr / ink.width, box.height * dpr / ink.height);
      canvas.width = size.width;
      canvas.height = size.height;
      paintInk(canvas, ink, false, undefined, { strokes: ink.portable.strokes });
    };
    const observer = new ResizeObserver(paint);
    observer.observe(canvas);
    paint();
    return () => observer.disconnect();
  }, [ink]);
  const edit = async () => {
    const anchor = surface.current;
    const image = anchor?.querySelector("img");
    if (!anchor || session.current || !owner.editable || !image?.naturalWidth) return;
    const controller = new AbortController();
    session.current = controller;
    setBusy(true);
    setError("");
    try {
      await writeOperation(async permit => {
        const { openPortableDrawing } = await import("./portable-drawing");
        await openPortableDrawing({
          moduleId: owner.moduleId, imageId: storageKey,
          inline: { anchor, signal: controller.signal },
          annotationStore: { width: image.naturalWidth, height: image.naturalHeight, load, save(document) {
            assertWritable(permit);
            localStorage.setItem(storageKey, JSON.stringify(imageAnnotationSource(document)));
            setInk(document);
          } },
        });
      });
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { session.current = null; if (anchor.isConnected) setBusy(false); }
  };
  return <>
    <div ref={surface} className="worksheet-question-annotation relative w-fit max-w-full" style={{ marginTop: seam }}>
      {children}
      {ink && <canvas ref={overlay} className="worksheet-question-ink pointer-events-none absolute inset-0 size-full" aria-hidden="true" />}
      {owner.editable && !busy && <Button type="button" size="icon-lg" variant="ghost"
        className="note-image-menu-button absolute top-2 right-2 size-11" aria-label={`Annotate ${alt.toLowerCase()}`} onClick={() => void edit()}><Pencil /></Button>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </>;
}
