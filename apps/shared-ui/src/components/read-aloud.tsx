import { useEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { useEditorState, type Editor } from "@tiptap/react";
import { invoke } from "@tauri-apps/api/core";
import { LoaderCircle, Pause, Play, Square, Volume2 } from "lucide-react";
import { toast } from "sonner";
import { useActiveEditor } from "@/lib/active-editor-context";
import { getFocusedSectionRange, sectionFocusKey } from "@/lib/section-focus";
import { appStore } from "@/lib/store";
import { Button } from "./ui/button";

export function ReadAloud() {
  const enabled = useSelector(appStore, state => state.readAloud);
  const { activeEditor } = useActiveEditor();
  if (!enabled || !activeEditor?.isReady) return null;
  return <Player key={activeEditor.moduleId} editor={activeEditor.editor} />;
}

function Player({ editor }: { editor: Editor }) {
  const [status, setStatus] = useState<"idle" | "loading" | "playing" | "paused">("idle");
  const current = useRef<AudioContext | null>(null);
  const section = useEditorState({ editor, selector: ({ editor }) => sectionFocusKey.getState(editor.state) });

  function stop() {
    if (!current.current) return;
    void current.current.close();
    current.current = null;
    setStatus("idle");
  }

  useEffect(() => stop, [editor, section]);

  async function read() {
    const { selection, doc } = editor.state;
    const { from, to } = selection.empty
      ? getFocusedSectionRange(editor.state) ?? { from: 0, to: doc.content.size }
      : selection;
    const text = doc.textBetween(from, to, "\n", " ").trim();
    if (!text) return toast("No text to read aloud.");

    const voice = localStorage.getItem("kokoro-voice") ?? "af_heart";
    const context = new AudioContext();
    current.current = context;
    setStatus("loading");
    try {
      await context.resume();
      const parts = text.match(/[^\n]{1,300}(?=\s|$)|[^\n]{1,300}/gu) ?? [];
      let end = 0;
      for (const part of parts) {
        if (!part.trim() || !/[\p{L}\p{N}]/u.test(part)) continue;
        if (current.current !== context) return;
        const wav = await invoke<string>("read_aloud", { text: part, voice });
        if (current.current !== context) return;
        const buffer = await context.decodeAudioData(Uint8Array.from(atob(wav), c => c.charCodeAt(0)).buffer);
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
      if (current.current === context && !end) toast("No text to read aloud.");
    } catch (error) {
      if (current.current === context) toast.error(typeof error === "string" ? error : "Couldn’t play speech.");
    } finally {
      if (current.current === context) stop();
    }
  }

  const paused = status === "paused";
  const label = paused ? "Resume reading" : "Pause reading";
  if (status === "idle") return (
    <Button variant="ghost" size="icon-sm" title="Read aloud" aria-label="Read aloud" onMouseDown={event => event.preventDefault()} onClick={read}>
      <Volume2 />
    </Button>
  );
  return (
    <div className="flex items-center text-primary">
      {status === "loading" ? <LoaderCircle aria-label="Generating speech" className="size-4 animate-spin" /> : <Button variant="ghost" size="icon-sm" title={label} aria-label={label} onClick={() => {
        if (paused) void current.current?.resume();
        else void current.current?.suspend();
        setStatus(paused ? "playing" : "paused");
      }}>
        {paused ? <Play /> : <Pause />}
      </Button>}
      <Button variant="ghost" size="icon-sm" title="Stop reading" aria-label="Stop reading" onClick={stop}><Square /></Button>
    </div>
  );
}
