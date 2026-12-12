import { capabilities } from "@/lib/backend";
import { IS_MAC } from "@/lib/platform";
import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

// iOS windows have no title bar or traffic lights, so they count as full screen.
export function useIsFullscreen() {
  const [isFullscreen, setIsFullscreen] = useState(capabilities.fullscreenLayout);

  useEffect(() => {
    if (!capabilities.windowControls) return;
    const appWindow = getCurrentWindow();

    let disposed = false;
    let latestRequest = 0;
    let settleTimer: number | undefined;
    let unlisten: (() => void) | undefined;

    const update = async () => {
      if (disposed) return;
      const request = ++latestRequest;
      try {
        const fullscreen = await appWindow.isFullscreen();
        if (!disposed && request === latestRequest) setIsFullscreen(fullscreen);
      } catch (error) {
        if (!disposed && request === latestRequest) {
          console.error("Failed to read window fullscreen state", error);
        }
      }
    };

    const refresh = () => {
      if (disposed) return;
      void update();
      if (!IS_MAC) return;

      // macOS can deliver the last resize before the fullscreen animation completes.
      window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(update, 750);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refresh();
    };

    void update();
    appWindow.onResized(refresh).then(fn => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(error => {
      if (!disposed) console.error("Failed to listen for window resizes", error);
    });

    if (IS_MAC) {
      window.addEventListener("focus", refresh);
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    return () => {
      disposed = true;
      window.clearTimeout(settleTimer);
      if (IS_MAC) {
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      unlisten?.();
    };
  }, []);

  return isFullscreen;
}
