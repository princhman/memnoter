import { useEffect, useRef, useState, type RefObject } from "react";
import { useSelector } from "@tanstack/react-store";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Pause, Play, SkipBack, SkipForward, Square, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { fromBase64 } from "@/lib/base64";
import { appStore } from "@/lib/store";
import { readingQueue, type Passage } from "@/lib/pdf-speech";
import type { PdfTextQuotePart } from "@/lib/pending-pdf-quote";
import { ToolButton } from "./ui/tool-button";

type ReaderProps = {
  pdf: PDFDocumentProxy;
  page: number;
  content: RefObject<HTMLElement | null>;
  canSeek: boolean;
  selection: () => PdfTextQuotePart[] | undefined;
  highlight: (passage: Passage | null) => void;
};

export function ReadAloud(props: ReaderProps) {
  const enabled = useSelector(appStore, state => state.readAloud);
  return enabled ? <Player {...props} /> : null;
}

function Player({ pdf, page, content, canSeek, selection, highlight }: ReaderProps) {
  const [status, setStatus] = useState<"idle" | "loading" | "playing" | "paused">("idle");
  const current = useRef<AudioContext | null>(null);
  const queue = useRef<ReturnType<typeof readingQueue> | null>(null);
  const position = useRef<Passage | null>(null);
  const paused = useRef(false);

  function stop() {
    if (current.current) void current.current.close();
    current.current = null;
    position.current = null;
    queue.current = null;
    paused.current = false;
    highlight(null);
    setStatus("idle");
  }

  useEffect(() => stop, [pdf]);

  async function play(startPage: number, offset: number, direction: 1 | -1 = 1) {
    const get = queue.current;
    if (!get) return;
    const previous = current.current;
    const context = new AudioContext();
    current.current = context;
    const cancelled = () => current.current !== context;
    const voice = localStorage.getItem("pdf-speech-voice") ?? "alba";
    setStatus("loading");
    try {
      if (previous) void previous.close();
      if (paused.current) await context.suspend();
      else await context.resume();
      let part = await get(startPage, offset, direction, cancelled);
      if (cancelled()) return;
      if (!part && direction < 0) part = position.current;
      if (!part && !position.current) toast("No selectable PDF text found. Scanned pages need OCR.");
      let end = 0;
      while (part && !cancelled()) {
        const wav = await invoke<string>("read_aloud", { text: part.text, voice });
        if (cancelled()) return;
        const buffer = await context.decodeAudioData(fromBase64(wav).buffer as ArrayBuffer);
        if (cancelled()) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const start = Math.max(context.currentTime, end);
        source.start(start);
        end = start + buffer.duration;
        // Follow the audio clock rather than synthesis completion. The next
        // passage can be buffered several seconds before it is heard.
        while (!cancelled() && context.currentTime < start) await new Promise(resolve => setTimeout(resolve, 40));
        if (cancelled()) return;
        position.current = part;
        highlight(part);
        setStatus(paused.current ? "paused" : "playing");
        part = await get(part.page, part.end, 1, cancelled);
      }
      while (!cancelled() && context.currentTime < end) await new Promise(resolve => setTimeout(resolve, 100));
    } catch (error) {
      if (!cancelled()) toast.error(typeof error === "string" ? error : "Couldn’t play speech.");
    } finally {
      if (!cancelled()) stop();
    }
  }

  function skip(direction: 1 | -1) {
    const part = position.current;
    if (part) void play(part.page, direction === 1 ? part.end : part.start, direction);
  }

  useEffect(() => {
    const reader = content.current;
    if (!reader || !canSeek || status === "idle") return;
    const seek = (event: MouseEvent) => {
      if (event.defaultPrevented || event.detail > 1 || selection()?.length) return;
      const layer = event.target instanceof Element && event.target.closest(".textLayer");
      const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
      if (!layer || !range || !layer.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) return;
      const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      let offset = range.startOffset;
      while (walker.nextNode() && walker.currentNode !== range.startContainer) {
        const node = walker.currentNode;
        if (node.nodeName === "BR") offset++;
        else if (node.nodeType === Node.TEXT_NODE) offset += node.textContent?.length ?? 0;
      }
      queue.current = readingQueue(pdf);
      void play(Number(layer.closest<HTMLElement>("[data-pdf-page]")?.dataset.pdfPage), offset);
    };
    reader.addEventListener("click", seek);
    return () => reader.removeEventListener("click", seek);
  });

  const label = status === "paused" ? "Resume reading" : "Pause reading";
  if (status === "idle") return (
    <ToolButton label="Read PDF aloud" onMouseDown={event => event.preventDefault()} onClick={() => {
      const parts = selection();
      queue.current = readingQueue(pdf, parts);
      void play(parts?.[0]?.source.page ?? page, -Infinity);
    }}><Volume2 /></ToolButton>
  );
  return (
    <div className="flex items-center text-foreground">
      <ToolButton label="Previous passage" disabled={status === "loading"} onClick={() => skip(-1)}><SkipBack /></ToolButton>
      {status === "loading" ? <span className="grid size-7 place-items-center"><LoaderCircle aria-label="Generating speech" className="size-4 animate-spin" /></span> : <ToolButton label={label} onClick={() => {
        paused.current = !paused.current;
        if (paused.current) void current.current?.suspend();
        else void current.current?.resume();
        setStatus(paused.current ? "paused" : "playing");
      }}>
        {status === "paused" ? <Play /> : <Pause />}
      </ToolButton>}
      <ToolButton label="Next passage" disabled={status === "loading"} onClick={() => skip(1)}><SkipForward /></ToolButton>
      <ToolButton label="Stop reading" onClick={stop}><Square /></ToolButton>
    </div>
  );
}
