import { useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IS_IOS } from "@/lib/platform";

// Full screen puts the tools in the app header; the pane gets one slim row,
// with the pane's own controls on either side of them.
export function ReaderTools({ children, fullscreen, leading, trailing }: { children: ReactNode; fullscreen: boolean; leading?: ReactNode; trailing?: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { if (fullscreen) setTarget(document.getElementById("pdf-toolbar")); }, [fullscreen]);
  if (fullscreen) return target && createPortal(children, target);
  return <div className={`pdf-reader-tools flex shrink-0 items-center gap-1 border-b bg-background px-1.5 ${IS_IOS ? "h-9" : "@container min-h-9 flex-wrap justify-end py-0.5"}`}>
    <div className={`pdf-reader-leading flex min-w-0 flex-1 items-center gap-1 ${!IS_IOS && leading ? "min-w-[min(100%,6rem)] @max-[23rem]:basis-full" : ""}`}>{leading}</div><div className="pdf-reader-controls contents">{children}</div>{trailing && <div className="pdf-reader-trailing contents">{trailing}</div>}
  </div>;
}
