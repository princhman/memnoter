import { useEffect, useRef, type ComponentProps } from "react";
import type { PdfViewer } from "./pdf-viewer";
import { Recording } from "./recording-block";
import { useLectureStatus } from "@/lib/lecture";
import { isNativeHost } from "@/lib/backend";
import { useDocuments } from "@/lib/use-documents";

export function RecordingViewer({ doc, leading, trailing }: ComponentProps<typeof PdfViewer>) {
  const recording = useLectureStatus()?.active?.id === doc.id;
  // A transcript watched live keeps following its last words after the stop.
  const live = useRef(recording);
  if (recording) live.current = true;
  // There is nowhere to move it to until it is saved to Files.
  const { data: docs } = useDocuments();
  const filed = !docs || docs.some(other => other.id === doc.id);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      if (live.current && atBottom.current) scroller.current!.scrollTop = scroller.current!.scrollHeight;
    });
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {(leading || trailing) && <div className="flex h-9 shrink-0 items-center gap-1 px-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-1">{leading}</div>
        {filed && trailing}
      </div>}
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto" onScroll={({ currentTarget: at }) => {
        atBottom.current = at.scrollHeight - at.scrollTop - at.clientHeight < 40;
      }}>
        <div ref={content} className="mx-auto w-full max-w-2xl p-4">
          <Recording key={doc.id} doc={doc} open named={!leading && !isNativeHost()} />
        </div>
      </div>
    </div>
  );
}
