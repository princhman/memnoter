import { Pause, Play, RotateCcw, SkipForward } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { surfaceClass } from "@/components/ui/surface";
import { useActiveEditor } from "@/lib/active-editor-context";
import { appStore, setSidebarOpen } from "@/lib/store";
import { cleanUpOnboardingModule, isOnboardingModule, ONBOARDING_SEEN, prepareOnboardingCleanup, REPLAY_ONBOARDING } from "@/lib/onboarding";
import { OnboardingIntro } from "./intro";
import { runWalkthrough, tourClock, visible } from "./walkthrough";
import "./onboarding.css";

const playbackSpeeds = [1, 1.5, 2] as const;

type Phase = "intro" | "tour" | "end" | "closing";

function shouldOpen() {
  try {
    return new URLSearchParams(location.search).has("tour") || localStorage.getItem(ONBOARDING_SEEN) !== "true";
  } catch {
    return false;
  }
}

export function Onboarding() {
  const [open, setOpen] = useState(shouldOpen);
  useEffect(() => {
    const replay = () => setOpen(true);
    window.addEventListener(REPLAY_ONBOARDING, replay);
    return () => window.removeEventListener(REPLAY_ONBOARDING, replay);
  }, []);
  return open ? <Tour onClose={() => setOpen(false)} /> : null;
}

function Tour({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { activeEditor } = useActiveEditor();
  const readyEditor = useRef(activeEditor);
  readyEditor.current = activeEditor;
  const [phase, setPhase] = useState<Phase>("intro");
  const [paused, setPaused] = useState(false);
  const [speedIndex, setSpeedIndex] = useState(0);
  const speed = playbackSpeeds[speedIndex];
  const [{ progress, caption }, setStep] = useState({ progress: 0, caption: "" });
  const [error, setError] = useState("");
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const playback = useRef({ paused, speed });
  playback.current = { paused, speed };
  const overlay = useRef<HTMLDivElement>(null);
  const pointerLayer = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const captionBox = useRef<HTMLParagraphElement>(null);
  const ripple = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const returnView = useRef({
    href: router.state.location.href,
    state: router.state.location.state,
    sidebar: appStore.state.sidebarOpen,
    focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    about: !!visible("#replay-onboarding"),
  });
  const startTour = useCallback(() => {
    setError("");
    setStep({ progress: 0, caption: "" });
    setPaused(false);
    setPhase("tour");
  }, []);

  useEffect(() => {
    const layer = pointerLayer.current;
    if (phase !== "tour" || !layer || !cursor.current || !ripple.current || !captionBox.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    layer.showPopover?.();
    // Native popovers join the top layer in opening order.
    document.addEventListener("beforetoggle", event => {
      if ((event as ToggleEvent).newState !== "open" || event.target === layer) return;
      queueMicrotask(() => {
        if (signal.aborted || !layer.matches(":popover-open")) return;
        layer.hidePopover();
        layer.showPopover();
      });
    }, { capture: true, signal });
    setSidebarOpen(true);
    void runWalkthrough({
      wait: tourClock(signal, () => playback.current),
      signal,
      cursor: cursor.current,
      ripple: ripple.current,
      caption: captionBox.current,
      step: (progress, caption) => setStep({ progress, caption }),
      returnHref: returnView.current.href,
      sidebarOpen: returnView.current.sidebar,
      reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      editor: () => {
        const active = readyEditor.current;
        return active?.isReady && !active.editor.isDestroyed && isOnboardingModule(active.moduleId)
          ? { editor: active.editor, id: active.moduleId } : undefined;
      },
      navigate: (where, module) => where === "settings"
        ? router.navigate({ to: "/settings", replace: true })
        : router.navigate({ to: "/review", search: { module }, replace: true }),
    }).then(() => {
      if (!controller.signal.aborted) setPhase("closing");
    }).catch(reason => {
      if (controller.signal.aborted) return;
      console.error("Onboarding walkthrough stopped:", reason);
      setError("The tour stopped early. You can watch again or start writing.");
      setPhase("closing");
    });
    return () => {
      controller.abort();
      if (layer.isConnected) layer.hidePopover?.();
    };
  }, [phase, router]);

  useEffect(() => {
    if (phase === "intro") overlay.current?.focus({ preventScroll: true });
    if (phase === "end") start.current?.focus({ preventScroll: true });
  }, [phase]);

  useEffect(() => {
    if (phase !== "closing" || closing.current || cleanupFailed) return;
    closing.current = true;
    void (async () => {
      const original = returnView.current;
      try {
        const dialog = visible('[data-slot="dialog-content"]');
        if (dialog?.querySelector('[data-slot="dialog-title"]')?.textContent === "New module") {
          dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click();
        }
        const hadDemo = prepareOnboardingCleanup();
        if (hadDemo && router.state.location.pathname !== "/settings") {
          // Leave the active editor or review before deleting its data. Loading
          // the original home first would see the temporary module and redirect.
          await router.navigate({ to: "/settings", replace: true });
        }
        await cleanUpOnboardingModule();
        if (router.state.location.href !== original.href) {
          await router.navigate({ href: original.href, replace: true, state: original.state });
        }
        if (original.about) visible("#settings-nav-about")?.click();
      } catch (reason) {
        console.error("Could not clean up the tour:", reason);
        setError("The tour module couldn’t be removed. Try again to finish cleanup.");
        setCleanupFailed(true);
        return;
      } finally {
        closing.current = false;
        setSidebarOpen(original.sidebar);
      }
      setPhase("end");
    })();
  }, [phase, cleanupFailed, router]);

  const finish = useCallback(() => {
    try { localStorage.setItem(ONBOARDING_SEEN, "true"); } catch { /* Storage is optional. */ }
    onClose();
    const { focus, about } = returnView.current;
    requestAnimationFrame(() => (about ? visible("#replay-onboarding") : focus)?.focus({ preventScroll: true }));
  }, [onClose]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const inside = overlay.current?.contains(event.target as Node);
      if (event.key === "Tab") {
        const buttons = overlay.current?.querySelectorAll<HTMLElement>("button:not(:disabled)");
        if (!buttons?.length) return;
        const index = [...buttons].findIndex(element => element === document.activeElement);
        const next = index === -1 ? (event.shiftKey ? buttons.length - 1 : 0)
          : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        buttons[next].focus({ preventScroll: true });
        return;
      }
      if (phase === "tour" && event.code === "Space" &&
        !(inside && (event.target as HTMLElement).closest("button"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) setPaused(value => !value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (phase === "end") finish();
        else setPhase("closing");
      } else if (!inside) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase, finish]);

  return createPortal(<div className="tour-overlay" ref={overlay} role="dialog" aria-label="Memnoter onboarding tour" tabIndex={-1}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}>
    {phase === "intro" && <OnboardingIntro onDone={startTour} />}
    {phase === "tour" && <>
      <div className="tour-pointer-layer" ref={pointerLayer} popover="manual">
        <div className="tour-cursor" ref={cursor} aria-hidden="true">
          <svg className="tour-arrow" viewBox="0 0 22 22"><path d="M4 2.5v15.2l4.1-3.9 2.7 6.1 2.6-1.1-2.7-6h5.8Z" fill="#111" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          <svg className="tour-beam" viewBox="0 0 22 22">
            <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#111" strokeWidth="3" strokeLinecap="round" />
            <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
        <div className="tour-ripple" ref={ripple} aria-hidden="true" />
        <div className="dark">
          <p className={`tour-caption ${surfaceClass}`} ref={captionBox} aria-live="polite">{caption}</p>
        </div>
      </div>
      <div className="tour-bar">
        <div className={`tour-controls ${surfaceClass}`}>
          <Button variant="ghost" size="icon" aria-label={paused ? "Play" : "Pause"}
            aria-keyshortcuts="Space" onClick={() => setPaused(value => !value)}>
            {paused ? <Play /> : <Pause />}
          </Button>
          <progress aria-label="Tour progress" max={7} value={progress} />
          <Button variant="ghost" size="sm" title="Playback speed" aria-label={`Playback speed ${speed}×. Cycle speed`}
            onClick={() => setSpeedIndex(index => (index + 1) % playbackSpeeds.length)}>{speed}×</Button>
          <Button variant="ghost" size="icon" aria-label="Skip tour" onClick={() => setPhase("closing")}><SkipForward /></Button>
        </div>
      </div>
    </>}
    {phase === "closing" && cleanupFailed && <div className={`tour-end ${surfaceClass}`}>
      <p role="alert">{error}</p>
      <Button onClick={() => { setError(""); setCleanupFailed(false); }}>Retry cleanup</Button>
    </div>}
    {phase === "end" && <div className={`tour-end ${surfaceClass}`}>
      {error && <p role="status">{error}</p>}
      <div className="flex justify-center gap-2">
        <Button variant="secondary" onClick={startTour}><RotateCcw />Watch again</Button>
        <Button ref={start} onClick={finish}>Start writing</Button>
      </div>
    </div>}
  </div>, document.body);
}
