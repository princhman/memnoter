import { useEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Pause, Play, Square, Volume2 } from "lucide-react";
import { toast } from "sonner";

import { fromBase64 } from "@/lib/base64";
import { appStore } from "@/lib/store";
import { ToolButton } from "./ui/tool-button";

type ReaderProps = { pdf: PDFDocumentProxy; page: number; selection: () => string | null | undefined };

async function* passages(pdf: PDFDocumentProxy, page: number, selected: string | null | undefined, cancelled: () => boolean) {
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
  for (let n = page; n <= pdf.numPages && !cancelled(); n++) {
    let text = selected;
    if (!text) {
      const content = await (await pdf.getPage(n)).getTextContent();
      text = content.items.map(item => "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "").join("");
    }
    const cleaned = text.replace(/(\p{L})-\s*\n(\p{Ll})/gu, "$1$2").replace(/\s+/g, " ").trim();
    for (const { segment } of sentences.segment(cleaned)) {
      for (const part of segment.match(/.{1,240}(?=\s|$)|.{1,240}/gu) ?? []) {
        if (cancelled()) return;
        if (/\p{L}|\p{N}/u.test(part)) yield part.trim();
      }
    }
    if (selected) return;
  }
}

export function ReadAloud(props: ReaderProps) {
  const enabled = useSelector(appStore, state => state.readAloud);
  return enabled ? <Player {...props} /> : null;
}

function Player({ pdf, page, selection }: ReaderProps) {
  const [status, setStatus] = useState<"idle" | "loading" | "playing" | "paused">("idle");
  const current = useRef<AudioContext | null>(null);

  function stop() {
    if (!current.current) return;
    void current.current.close();
    current.current = null;
    setStatus("idle");
  }

  useEffect(() => stop, [pdf]);

  async function read() {
    const selected = selection();
    const voice = localStorage.getItem("pdf-speech-voice") ?? "alba";
    const context = new AudioContext();
    current.current = context;
    setStatus("loading");
    try {
      await context.resume();
      let end = 0;
      for await (const part of passages(pdf, page, selected, () => current.current !== context)) {
        if (current.current !== context) return;
        const wav = await invoke<string>("read_aloud", { text: part, voice });
        if (current.current !== context) return;
        const buffer = await context.decodeAudioData(fromBase64(wav).buffer as ArrayBuffer);
        if (current.current !== context) return;
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const start = Math.max(context.currentTime, end);
        source.start(start);
        end = start + buffer.duration;
        setStatus(state => state === "loading" ? "playing" : state);
        // Keep one passage ahead. The audio clock also stops while paused.
        while (current.current === context && context.currentTime < start) {
          await new Promise(resolve => setTimeout(resolve, 150));
        }
      }
      while (current.current === context && context.currentTime < end) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      if (current.current === context && !end) toast("No selectable PDF text found. Scanned pages need OCR.");
    } catch (error) {
      if (current.current === context) toast.error(typeof error === "string" ? error : "Couldn’t play speech.");
    } finally {
      if (current.current === context) stop();
    }
  }

  const paused = status === "paused";
  const label = paused ? "Resume reading" : "Pause reading";
  if (status === "idle") return (
    <ToolButton label="Read PDF aloud" onMouseDown={event => event.preventDefault()} onClick={read}>
      <Volume2 />
    </ToolButton>
  );
  return (
    <div className="flex items-center text-foreground">
      {status === "loading" ? <LoaderCircle aria-label="Generating speech" className="size-4 animate-spin" /> : <ToolButton label={label} onClick={() => {
        if (paused) void current.current?.resume();
        else void current.current?.suspend();
        setStatus(paused ? "playing" : "paused");
      }}>
        {paused ? <Play /> : <Pause />}
      </ToolButton>}
      <ToolButton label="Stop reading" onClick={stop}><Square /></ToolButton>
    </div>
  );
}
