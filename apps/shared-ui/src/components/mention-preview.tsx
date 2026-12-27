import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, PanelRight } from "lucide-react";
import type { Editor } from "@tiptap/core";
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from "pdfjs-dist";
import type { DocumentRecord } from "@/lib/documents";
import { loadStoredNote } from "@/lib/note-index";
import { extractFromDoc, extractFromYDoc } from "@/lib/search-text";
import { requestSyncedFile } from "@/lib/sync/file-requests";
import { pdfDestinationActions, pdfDestinationLabels, runPdfDestinationShortcut, type PdfDestinationHandlers } from "@/lib/pdf-destinations";
import { formatKeys } from "@/lib/shortcuts";
import { ToolButton } from "./ui/tool-button";

export function NoteMentionPreview({ id, editor }: { id: string; editor?: Editor }) {
  const note = useQuery({
    queryKey: ["mention-preview", id],
    enabled: !editor,
    staleTime: 0,
    queryFn: async () => {
      const doc = await loadStoredNote(id);
      try { return extractFromYDoc(doc).body.slice(0, 600); }
      finally { doc.destroy(); }
    },
  });
  const text = editor ? extractFromDoc(editor.state.doc).body.slice(0, 600) : note.data;
  return <p className="whitespace-pre-wrap break-words text-sm">{text || (note.isError
    ? "Could not load note"
    : !editor && note.isPending ? "Loading note…" : "Empty note")}</p>;
}

const PREVIEW_WIDTH = 184;
const PREVIEW_HEIGHT = 188;
const THUMBNAIL_LIMIT = 24;
const thumbnails = new Map<string, HTMLCanvasElement>();
const pendingThumbnails = new WeakMap<PDFDocumentProxy, Map<string, Promise<HTMLCanvasElement>>>();

function thumbnailKey(id: string, number: number) {
  return JSON.stringify([id, number, window.devicePixelRatio]);
}

function cachedThumbnail(key: string) {
  const canvas = thumbnails.get(key);
  if (canvas) {
    thumbnails.delete(key);
    thumbnails.set(key, canvas);
  }
  return canvas;
}

function renderThumbnail(pdf: PDFDocumentProxy, key: string, number: number) {
  let pending = pendingThumbnails.get(pdf);
  if (!pending) {
    pending = new Map();
    pendingThumbnails.set(pdf, pending);
  }
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const pixelRatio = window.devicePixelRatio;
  const task = pdf.getPage(number).then(async page => {
    const size = page.getViewport({ scale: 1 });
    const scale = Math.min(PREVIEW_WIDTH / size.width, PREVIEW_HEIGHT / size.height) * pixelRatio;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, viewport }).promise;
    if (thumbnails.size >= THUMBNAIL_LIMIT) {
      const oldest = thumbnails.keys().next();
      if (!oldest.done) thumbnails.delete(oldest.value);
    }
    thumbnails.set(key, canvas);
    return canvas;
  }).finally(() => pending.delete(key));
  pending.set(key, task);
  return task;
}

function warmThumbnail(pdf: PDFDocumentProxy, id: string, number: number) {
  if (number < 1 || number > pdf.numPages) return;
  const key = thumbnailKey(id, number);
  if (!thumbnails.has(key)) void renderThumbnail(pdf, key, number).catch(() => {});
}

type PdfMentionDocument = { id: string; signal: AbortSignal } &
  ({ kind: "ready"; pdf: PDFDocumentProxy } | { kind: "error" });

export function usePdfMentionDocument(id: string | undefined) {
  const [result, setResult] = useState<PdfMentionDocument>();
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    let task: PDFDocumentLoadingTask | undefined;
    const destroy = () => { void task?.destroy().catch(() => {}); };
    void import("@/lib/pdf-loading").then(async ({ loadPdf }) => {
      task = await loadPdf(id, signal);
      if (signal.aborted) { destroy(); return; }
      const pdf = await task.promise;
      if (signal.aborted) return;
      setResult({ kind: "ready", id, signal, pdf });
      warmThumbnail(pdf, id, 1);
    }).catch(() => {
      if (!signal.aborted) setResult({ kind: "error", id, signal });
    });
    return () => { controller.abort(); destroy(); };
  }, [id, attempt]);
  return { document: result?.id === id && !result?.signal.aborted ? result : undefined, retry };
}

export function PdfMentionPreview({ file, page, browsePages, pdfDocument, destinations, editorElement }: {
  file: DocumentRecord;
  page: number;
  browsePages: boolean;
  pdfDocument: PdfMentionDocument | undefined;
  destinations?: PdfDestinationHandlers;
  editorElement?: HTMLElement;
}) {
  useEffect(() => {
    if (!file.available) requestSyncedFile(file.id);
  }, [file.id, file.available]);
  useLayoutEffect(() => {
    if (!destinations || !editorElement) return;
    const handle = (event: KeyboardEvent) => {
      if (event.target === editorElement && editorElement === document.activeElement) {
        runPdfDestinationShortcut(event, destinations);
      }
    };
    // The editor keeps focus while browsing suggestions. Prefer its preview
    // over a PDF that happens to be open beside the note.
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [destinations, editorElement]);

  return <div className="relative flex flex-col" style={{ height: `min(${PREVIEW_HEIGHT}px, var(--suggestion-max-height, ${PREVIEW_HEIGHT}px))` }}>
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)] place-items-center">
      {!file.available ? <PreviewStatus message="Downloading PDF…" />
        : pdfDocument?.kind === "error" ? <PreviewStatus message="Could not load PDF" />
        : <PdfPreviewPage key={page} id={file.id} pdf={pdfDocument?.pdf} number={page} browsePages={browsePages} />}
    </div>
    {destinations?.beside && <ToolButton
      label={pdfDestinationLabels.beside}
      hint={formatKeys(pdfDestinationActions.beside.keys)}
      size="icon-xs"
      className="absolute top-1 right-1 text-foreground"
      onClick={destinations.beside}
      onKeyDown={event => {
        if (runPdfDestinationShortcut(event.nativeEvent, destinations)) event.stopPropagation();
      }}
    >
      <span className="relative [filter:drop-shadow(0_0_1px_var(--background))_drop-shadow(0_0_1px_var(--background))]">
        <PanelRight />
        <ArrowUpRight strokeWidth={3} className="absolute -right-1 -bottom-1 !size-2.5 rounded-full bg-background" />
      </span>
    </ToolButton>}
  </div>;
}

function PreviewStatus({ message }: { message: string }) {
  return <p role="status" className="text-sm text-muted-foreground">{message}</p>;
}

function PdfPreviewPage({ id, pdf, number, browsePages }: {
  id: string;
  pdf: PDFDocumentProxy | undefined;
  number: number;
  browsePages: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const key = thumbnailKey(id, number);
  useLayoutEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    let cancelled = false;
    const show = (thumbnail: HTMLCanvasElement) => {
      if (cancelled) return;
      element.width = thumbnail.width;
      element.height = thumbnail.height;
      context.drawImage(thumbnail, 0, 0);
      setState("ready");
    };
    const cached = cachedThumbnail(key);
    if (cached) show(cached);
    else if (pdf) void renderThumbnail(pdf, key, number).then(show).catch(() => {
      if (!cancelled) setState("error");
    });
    return () => { cancelled = true; };
  }, [pdf, key, number]);

  useEffect(() => {
    if (!browsePages || !pdf || state !== "ready") return;
    const timeout = window.setTimeout(() => {
      warmThumbnail(pdf, id, number + 1);
      warmThumbnail(pdf, id, number - 1);
    }, 60);
    return () => window.clearTimeout(timeout);
  }, [browsePages, pdf, id, number, state]);

  return <>
    {state === "error" && <PreviewStatus message="Could not preview page" />}
    {state === "loading" && <div role="status" className="h-full w-full rounded bg-muted"><span className="sr-only">Loading page…</span></div>}
    <canvas ref={canvas} role="img" aria-label={`PDF page ${number}`} hidden={state !== "ready"}
      className="min-h-0 min-w-0 max-h-full max-w-full object-contain shadow-sm" />
  </>;
}
