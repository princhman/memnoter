import { createContext, useContext, useEffect, useRef, useState, type ComponentProps } from "react";
import { useSelector } from "@tanstack/react-store";
import { useDarkTheme } from "@/hooks/use-dark-theme";
import { appStore } from "@/lib/store";
import { call } from "@/lib/backend";
import { editorHost } from "@/lib/editor-host";
import { adaptedUrl, cachedAdaptedUrl } from "@/lib/image-adapt";
import { useSyncedImageUrl } from "@/lib/synced-image";
import { questionCropClass } from "./question-reading-layout";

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

function NearbyCrop({ assetId, alt, seam, onLoad, as: Container = "div", space }: CropProps & { space: React.ReactNode }) {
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
  return (
    <Container className={Container === "figure" ? "question-sheet-crop w-fit max-w-full" : "question-sheet-crop"}>
      <img decoding="async" src={adapted ?? image.data} alt={alt} className={questionCropClass} style={{ marginTop: seam, backgroundColor: adapted ? undefined : "white" }}
        onLoad={event => onLoad?.(event.currentTarget)} onError={() => setFailed(true)} />
    </Container>
  );
}
