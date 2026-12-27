import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { surfaceClass } from "@/components/ui/surface";
import { useActiveEditor } from "@/lib/active-editor-context";
import { useBankGate } from "@/lib/question-bank";
import { appStore, setSidebarOpen } from "@/lib/store";
import { cleanUpOnboardingModule, isOnboardingModule, ONBOARDING_SEEN, prepareOnboardingCleanup, REPLAY_ONBOARDING } from "@/lib/onboarding";
import { call, isOnboardingSandbox, isTauri } from "@/lib/backend";
import { toast } from "sonner";
import { flushAll } from "@/lib/write-lifecycle";
import { OnboardingIntro } from "./intro";
import { TourPanel } from "./panel";
import { steps } from "./script";
import { runWalkthrough, sendTourKey, tourClock, tourKeys, visible, type TourSession } from "./walkthrough";
import "./onboarding.css";

// Page changes crossfade instead of cutting, where the engine supports it.
async function softly(change: () => Promise<void>) {
  const start = (document as Document & { startViewTransition?: (update: () => Promise<void>) => { finished: Promise<void> } }).startViewTransition;
  if (!start || matchMedia("(prefers-reduced-motion: reduce)").matches) return change();
  await start.call(document, change).finished.catch(() => {});
}

const playbackSpeeds = [1, 1.5, 2] as const;

function useStoredIndex(key: string) {
  const [index, setIndex] = useState(() => {
    try { const stored = Number(localStorage.getItem(key)); return stored > 0 && stored < playbackSpeeds.length ? stored : 0; } catch { return 0; }
  });
  useEffect(() => { try { localStorage.setItem(key, String(index)); } catch { /* Storage is optional. */ } }, [key, index]);
  return [index, setIndex] as const;
}

type Phase = "intro" | "tour" | "end" | "closing";

function shouldOpen() {
  if (isOnboardingSandbox()) return true;
  try {
    return new URLSearchParams(location.search).has("tour") || localStorage.getItem(ONBOARDING_SEEN) !== "true";
  } catch {
    return false;
  }
}

export function Onboarding() {
  const [open, setOpen] = useState(() => shouldOpen() && (!isTauri() || isOnboardingSandbox()));
  useEffect(() => {
    // A debug desktop build opens the tour by itself only on an offline
    // preview vault; on a copy of real notes it would stop at the first step.
    if (!isTauri() || isOnboardingSandbox() || !shouldOpen()) return;
    void call<{ offlinePreview: boolean }>("sync_status")
      .then(status => { if (status.offlinePreview) setOpen(true); })
      .catch(() => { /* Leave the tour closed. */ });
  }, []);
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
  const bankEnabled = useBankGate();
  const bankGate = useRef(bankEnabled);
  bankGate.current = bankEnabled;
  const readyEditor = useRef(activeEditor);
  readyEditor.current = activeEditor;
  const [phase, setPhase] = useState<Phase>("intro");
  const [paused, setPaused] = useState(false);
  // Actions and voice have their own speeds; both and mute are remembered.
  const [speedIndex, setSpeedIndex] = useStoredIndex("memnoter:tour-speed");
  const speed = playbackSpeeds[speedIndex];
  const [voiceSpeedIndex, setVoiceSpeedIndex] = useStoredIndex("memnoter:tour-voice-speed");
  const voiceSpeed = playbackSpeeds[voiceSpeedIndex];
  const [muted, setMuted] = useState(() => { try { return localStorage.getItem("memnoter:tour-muted") === "true"; } catch { return false; } });
  useEffect(() => { try { localStorage.setItem("memnoter:tour-muted", String(muted)); } catch { /* Storage is optional. */ } }, [muted]);
  const [step, setStep] = useState(0);
  // Covers the app while a jump rebuilds earlier steps, so that replay never flashes by.
  const [veiled, setVeiled] = useState(false);
  const [request, setRequest] = useState({ step: 0, jump: false });
  const running = useRef<Promise<void>>(Promise.resolve());
  const [error, setError] = useState("");
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const playback = useRef({ paused, speed, voiceSpeed, muted });
  playback.current = { paused, speed, voiceSpeed, muted };
  const overlay = useRef<HTMLDivElement>(null);
  const pointerLayer = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const subtitle = useRef<HTMLParagraphElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  // Set when the person uses the app mid-tour; playing again rebuilds the current step.
  const touched = useRef(false);
  const reached = useRef(0);
  const session = useRef<TourSession>({ done: new Set(), snapshots: new Map() });
  const returnView = useRef({
    href: router.state.location.href,
    state: router.state.location.state,
    sidebar: appStore.state.sidebarOpen,
    focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
    about: !!visible("#replay-onboarding"),
  });
  const startTour = useCallback(() => {
    setError("");
    setStep(0);
    setRequest({ step: 0, jump: !!session.current.module });
    setPaused(false);
    setPhase("tour");
  }, []);
  // The tour window's Help menu restarts the tour from the welcome.
  useEffect(() => {
    const restart = () => setPhase("intro");
    window.addEventListener(REPLAY_ONBOARDING, restart);
    return () => window.removeEventListener(REPLAY_ONBOARDING, restart);
  }, []);

  // Closes what an interrupted step left open.
  const closeTransient = useCallback(() => {
    const dialog = visible('[data-slot="dialog-content"][data-open]');
    const title = dialog?.querySelector('[data-slot="dialog-title"]')?.textContent;
    if (dialog && (title === "New module" || title === "Image occlusion")) {
      [...dialog.querySelectorAll("button")].find(button => button.textContent === "Cancel")?.click();
    }
    if ((title === "Add todo" || title === "Search modules and commands") && dialog) sendTourKey(dialog, "Escape");
    if (title === "Study more" || title === "Keyboard shortcuts" || title === "Restore backup?") {
      dialog?.querySelector<HTMLButtonElement>('button[data-slot="dialog-close"]')?.click();
    }
    const expanded = visible('button[aria-expanded="true"][aria-label="Create or add files"], button[aria-expanded="true"][aria-label="Add module"]');
    if (expanded) expanded.click();
  }, []);

  const reset = useCallback(async () => {
    const original = returnView.current;
    closeTransient();
    session.current = { done: new Set(), snapshots: new Map() };
    if (prepareOnboardingCleanup()) {
      // Drain admitted image, note, todo and review writes, then leave the
      // temporary editor before deleting the module and its files.
      await flushAll({ navigation: true });
      if (router.state.location.pathname !== "/settings") {
        await router.navigate({ to: "/settings", replace: true });
      }
      await cleanUpOnboardingModule();
    }
    if (router.state.location.href !== original.href) {
      await router.navigate({ href: original.href, replace: true, state: original.state });
    }
  }, [router, closeTransient]);

  const jumpTo = useCallback((index: number) => {
    if (index < 0 || index >= steps.length) return;
    touched.current = false;
    setStep(index);
    setRequest({ step: index, jump: true });
  }, []);

  const togglePause = useCallback(() => {
    if (paused && touched.current) {
      jumpTo(step);
      setPaused(false);
    } else setPaused(value => !value);
  }, [paused, step, jumpTo]);

  // The app stays usable during the tour: a real click or key press in it pauses
  // the cursor, so it never fights the person for the editor.
  useEffect(() => {
    if (phase !== "tour") return;
    function onUse(event: Event) {
      if (!event.isTrusted || (event instanceof KeyboardEvent && tourKeys.has(event))) return;
      const target = event.target as Node;
      if (pointerLayer.current?.contains(target) || overlay.current?.contains(target)) return;
      if (event instanceof KeyboardEvent && (event.target === document.body)) return;
      touched.current = true;
      setPaused(true);
    }
    window.addEventListener("pointerdown", onUse, true);
    window.addEventListener("keydown", onUse, true);
    return () => {
      window.removeEventListener("pointerdown", onUse, true);
      window.removeEventListener("keydown", onUse, true);
    };
  }, [phase]);

  useEffect(() => {
    const layer = pointerLayer.current;
    const elements = { cursor: cursor.current, subtitle: subtitle.current };
    if (phase !== "tour" || !layer || !elements.cursor || !elements.subtitle) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { cursor: arrow, subtitle: line } = elements;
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
    const previous = running.current;
    running.current = (async () => {
      await previous;
      signal.throwIfAborted();
      if (request.jump) {
        // Jumps continue in the same module; only going back to the start rebuilds it.
        const module = session.current.module;
        if (request.step === 0 || !module || !isOnboardingModule(module)) {
          setVeiled(true);
          line.textContent = "";
          arrow.removeAttribute("data-visible");
          await reset();
        } else closeTransient();
      }
      signal.throwIfAborted();
      setSidebarOpen(true);
      await runWalkthrough({
        wait: tourClock(signal, () => playback.current),
        playback: () => playback.current,
        signal,
        cursor: arrow,
        subtitle: line,
        step: index => { reached.current = index; setStep(index); setVeiled(false); },
        startAt: request.step,
        session: session.current,
        returnHref: returnView.current.href,
        sidebarOpen: returnView.current.sidebar,
        bankEnabled: () => bankGate.current,
        reduced: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        editor: () => {
          const active = readyEditor.current;
          return active?.isReady && !active.editor.isDestroyed && isOnboardingModule(active.moduleId)
            ? { editor: active.editor, id: active.moduleId } : undefined;
        },
        navigate: (where, module) => softly(() => where === "settings"
          ? router.navigate({ to: "/settings", replace: true })
          : where === "note"
            ? router.navigate({ to: "/$moduleId", params: { moduleId: module! }, replace: true })
          : where === "files"
            ? router.navigate({ to: "/files", search: { module }, replace: true })
            : router.navigate({ to: where === "questions" ? "/questions" : "/review", search: { module }, replace: true })),
      });
      if (!signal.aborted) setPhase("closing");
    })().catch(reason => {
      if (signal.aborted) return;
      console.error("Onboarding walkthrough stopped:", reason);
      const message = reason instanceof Error ? reason.message : String(reason);
      if (import.meta.env.DEV) {
        // Debug builds keep the last failures, for fixing steps.
        try {
          const log = JSON.parse(localStorage.getItem("memnoter:tour-failures") ?? "[]") as unknown[];
          log.push({ at: new Date().toISOString(), step: steps[reached.current]?.id, message, stack: reason instanceof Error ? reason.stack : undefined, path: location.pathname + location.search });
          localStorage.setItem("memnoter:tour-failures", JSON.stringify(log.slice(-20)));
        } catch { /* Storage is optional. */ }
      }
      setError(`It got stuck at “${steps[reached.current]?.title}”.${import.meta.env.DEV ? ` (${message})` : ""} Watch again, or start writing.`);
      setPhase("closing");
    });
    return () => {
      controller.abort();
      if (layer.isConnected) layer.hidePopover?.();
    };
  }, [phase, request, reset, closeTransient, router]);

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
        await running.current;
        await reset();
        if (original.about) visible("#settings-nav-about")?.click();
      } catch (reason) {
        console.error("Could not clean up the tour:", reason);
        setError("The tour’s demo module couldn’t be removed.");
        setCleanupFailed(true);
        return;
      } finally {
        closing.current = false;
        setSidebarOpen(original.sidebar);
      }
      setPhase("end");
    })();
  }, [phase, cleanupFailed, reset]);

  const finish = useCallback(() => {
    if (isOnboardingSandbox()) {
      void call("confirm_exit").catch(error => toast.error("Could not close the tour", { description: String(error) }));
      return;
    }
    try { localStorage.setItem(ONBOARDING_SEEN, "true"); } catch { /* Storage is optional. */ }
    onClose();
    const { focus, about } = returnView.current;
    requestAnimationFrame(() => (about ? visible("#replay-onboarding") : focus)?.focus({ preventScroll: true }));
  }, [onClose]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (tourKeys.has(event)) return;
      const inside = overlay.current?.contains(event.target as Node);
      // In the tour the app keeps its keys; shortcuts apply only from the panel or with nothing focused.
      const ours = inside || event.target === document.body;
      const passive = phase === "tour" || phase === "end";
      if (passive && !ours) return;
      if (event.key === "Tab") {
        if (passive) return;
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
      if (phase === "tour" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) jumpTo(step + (event.key === "ArrowLeft" ? -1 : 1));
      } else if (phase === "tour" && event.code === "Space" &&
        !(inside && (event.target as HTMLElement).closest("button"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!event.repeat) togglePause();
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (phase === "end") finish();
        else setPhase("closing");
      } else if (!inside && !passive) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase, finish, jumpTo, step, togglePause]);

  return createPortal(<div className="tour-overlay" ref={overlay} role={phase === "tour" || phase === "end" ? "region" : "dialog"} aria-label="Memnoter onboarding tour" tabIndex={-1} data-phase={phase}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}>
    {phase === "intro" && <OnboardingIntro onDone={startTour} muted={muted} />}
    {phase === "tour" && <>
      <div className="tour-pointer-layer" ref={pointerLayer} popover="manual">
        <div className="tour-veil" data-on={veiled || undefined} aria-hidden="true" />
        <div className="tour-cursor" ref={cursor} aria-hidden="true">
          <svg className="tour-arrow" viewBox="0 0 22 22"><path d="M4 2.5v15.2l4.1-3.9 2.7 6.1 2.6-1.1-2.7-6h5.8Z" fill="#111" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg>
          <svg className="tour-beam" viewBox="0 0 22 22">
            <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#111" strokeWidth="3" strokeLinecap="round" />
            <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
          </svg>
        </div>
        <div className="dark">
          <p className={`tour-subtitle ${surfaceClass}`} ref={subtitle} aria-live="polite" />
        </div>
        <TourPanel step={step} paused={paused} speed={speed} voiceSpeed={voiceSpeed} muted={muted} container={pointerLayer} onJump={jumpTo}
          onVoiceSpeed={() => setVoiceSpeedIndex(index => (index + 1) % playbackSpeeds.length)}
          onMute={() => setMuted(value => !value)}
          onPause={togglePause}
          onWelcome={() => setPhase("intro")}
          onSpeed={() => setSpeedIndex(index => (index + 1) % playbackSpeeds.length)}
          onSkip={() => setPhase("closing")} />
      </div>
    </>}
    {phase === "closing" && cleanupFailed && <div className={`tour-end ${surfaceClass}`} role="alert">
      <div>
        <h2>Couldn’t finish cleaning up</h2>
        <p>{error}</p>
      </div>
      <div className="flex justify-end">
        <Button size="sm" onClick={() => { setError(""); setCleanupFailed(false); }}>Retry cleanup</Button>
      </div>
    </div>}
    {phase === "end" && <div className={`tour-end ${surfaceClass}`} role="status">
      <div>
        <h2>{error ? "The tour stopped early" : "That’s the tour"}</h2>
        <p>{error || "Take it again any time from Help."}</p>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={startTour}><RotateCcw />Watch again</Button>
        <Button ref={start} size="sm" onClick={finish}>Start writing</Button>
      </div>
    </div>}
  </div>, document.body);
}
