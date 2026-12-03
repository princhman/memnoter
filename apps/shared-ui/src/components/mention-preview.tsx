import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { DocumentRecord } from "@/lib/documents";
import { loadStoredNote } from "@/lib/note-index";
import { extractFromDoc, extractFromYDoc } from "@/lib/search-text";
import { requestSyncedFile } from "@/lib/sync/file-requests";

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

export function PdfMentionPreview({ file, page, onLoad }: {
  file: DocumentRecord;
  page: number;
  onLoad: (id: string, count: number) => void;
}) {
  const [result, setResult] = useState<{ kind: "loaded"; pdf: PDFDocumentProxy } | { kind: "error" }>();
  useEffect(() => {
    if (!file.available) {
      requestSyncedFile(file.id);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let destroy: (() => void) | undefined;
    void import("@/lib/pdf-loading").then(async ({ loadPdf }) => {
      const task = await loadPdf(file.id, signal);
      destroy = () => { void task.destroy(); };
      if (signal.aborted) { destroy(); return; }
      const pdf = await task.promise;
      if (!signal.aborted) {
        onLoad(file.id, pdf.numPages);
        setResult({ kind: "loaded", pdf });
      }
    }).catch(() => { if (!signal.aborted) setResult({ kind: "error" }); });
    return () => { controller.abort(); destroy?.(); };
  }, [file.id, file.available, onLoad]);

  if (!file.available) return <p role="status" className="text-sm text-muted-foreground">Downloading PDF…</p>;
  if (result?.kind === "error") return <p role="status" className="text-sm text-muted-foreground">Could not load PDF</p>;
  if (!result) return <p role="status" className="text-sm text-muted-foreground">Loading PDF…</p>;
  return <PdfPreviewPage key={page} pdf={result.pdf} number={page} />;
}

function PdfPreviewPage({ pdf, number }: { pdf: PDFDocumentProxy; number: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    let cancelled = false;
    let render: RenderTask | undefined;
    void pdf.getPage(number).then(async page => {
      if (cancelled) return;
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 560 / Math.max(size.width, size.height) });
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      render = page.render({ canvas: element, viewport });
      await render.promise;
      if (!cancelled) setState("ready");
    }).catch(() => { if (!cancelled) setState("error"); });
    return () => { cancelled = true; render?.cancel(); };
  }, [pdf, number]);

  return <>
    {state !== "ready" && <p role="status" className="text-sm text-muted-foreground">{state === "error" ? "Could not preview page" : "Loading page…"}</p>}
    <canvas ref={canvas} role="img" aria-label={`PDF page ${number}`} hidden={state !== "ready"}
      className="mx-auto max-h-[min(16rem,var(--suggestion-max-height,16rem))] max-w-full object-contain shadow-sm" />
  </>;
}
