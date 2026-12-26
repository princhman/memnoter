import { CircleHelp, Pause, Play, RotateCcw, SkipForward } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { surfaceClass } from "@/components/ui/surface";
import { useActiveEditor } from "@/lib/active-editor-context";
import { appStore, setSidebarOpen } from "@/lib/store";
import { cleanUpOnboardingModule, isOnboardingModule, ONBOARDING_SEEN, prepareOnboardingCleanup, REPLAY_ONBOARDING } from "@/lib/onboarding";
import { answerFor } from "./answers";
import { OnboardingIntro } from "./intro";
import { runWalkthrough, tourClock, visible } from "./walkthrough";
import "./onboarding.css";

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
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState("");
  const [{ progress, caption }, setStep] = useState({ progress: 0, caption: "" });
  const [error, setError] = useState("");
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const frozen = useRef(false);
  frozen.current = paused || asking || !!question;
  const overlay = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const ripple = useRef<HTMLDivElement>(null);
  const ask = useRef<HTMLInputElement>(null);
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
    setAsking(false);
    setQuestion("");
    setPhase("tour");
  }, []);

  useEffect(() => {
    if (phase !== "tour" || !cursor.current || !ripple.current) return;
    const controller = new AbortController();
    setSidebarOpen(true);
    void runWalkthrough({
      wait: tourClock(controller.signal, () => frozen.current),
      cursor: cursor.current,
      ripple: ripple.current,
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
    return () => controller.abort();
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

  const continueTour = () => {
    setQuestion("");
    setPaused(false);
    setAsking(false);
    overlay.current?.querySelector<HTMLButtonElement>(".tour-play")?.focus({ preventScroll: true });
  };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const inside = overlay.current?.contains(event.target as Node);
      if (event.key === "Tab") {
        const buttons = overlay.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input");
        if (!buttons?.length) return;
        const index = [...buttons].findIndex(element => element === document.activeElement);
        const next = index === -1 ? (event.shiftKey ? buttons.length - 1 : 0)
          : (index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
        event.preventDefault();
        event.stopImmediatePropagation();
        buttons[next].focus({ preventScroll: true });
        return;
      }
      if (phase === "tour" && event.key === "/" && event.target !== ask.current && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        event.stopImmediatePropagation();
        ask.current?.focus({ preventScroll: true });
      } else if (phase === "tour" && event.code === "Space" && event.target !== ask.current &&
        !(inside && (event.target as HTMLElement).closest("button"))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (question) continueTour();
        else if (!event.repeat) setPaused(value => !value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (asking) ask.current?.blur();
        else if (question) continueTour();
        else if (phase === "end") finish();
        else setPhase("closing");
      } else if (!inside) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [phase, asking, question, finish]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = ask.current;
    if (!input?.value.trim()) return;
    setQuestion(input.value.trim());
    input.value = "";
    input.blur();
  }

  return createPortal(<div className="tour-overlay" ref={overlay} role="dialog" aria-label="Memnoter onboarding tour" tabIndex={-1}
    onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
    onKeyDown={event => event.stopPropagation()}>
    {phase === "intro" && <OnboardingIntro onDone={startTour} />}
    {phase === "tour" && <>
      <div className="tour-cursor" ref={cursor} aria-hidden="true">
        <svg className="tour-arrow" viewBox="0 0 22 22"><path d="M4 2.5v15.2l4.1-3.9 2.7 6.1 2.6-1.1-2.7-6h5.8Z" fill="#111" stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" /></svg>
        <svg className="tour-beam" viewBox="0 0 22 22">
          <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#111" strokeWidth="3" strokeLinecap="round" />
          <path d="M2 3h4m-2 0v16m-2 0h4" fill="none" stroke="#fff" strokeWidth="1.3" strokeLinecap="round" />
        </svg>
      </div>
      <div className="tour-ripple" ref={ripple} aria-hidden="true" />
      <div className="tour-bar">
        <div className="tour-caption-slot" aria-live="polite">
          {caption && <p className="tour-caption" key={caption}>{caption}</p>}
        </div>
        <div className={`tour-controls ${surfaceClass}`}>
          <Button className="tour-play" variant="ghost" size="icon" aria-label={frozen.current ? "Play" : "Pause"}
            aria-keyshortcuts="Space" onClick={() => question || asking ? continueTour() : setPaused(value => !value)}>
            {frozen.current ? <Play /> : <Pause />}
          </Button>
          <progress aria-label="Tour progress" max={7} value={progress} />
          <form className="tour-ask" onSubmit={submit}>
            <CircleHelp size={16} aria-hidden="true" />
            <Input ref={ask} type="text" maxLength={300} placeholder="Ask anything about Memnoter" aria-label="Ask anything about Memnoter"
              aria-keyshortcuts="/" autoComplete="off" onFocus={() => setAsking(true)} onBlur={() => setAsking(false)} />
          </form>
          <Button variant="ghost" size="icon" aria-label="Skip tour" onClick={() => setPhase("closing")}><SkipForward /></Button>
        </div>
        {question && <div className={`tour-answer ${surfaceClass}`}>
          <div role="status"><p className="font-medium">{question}</p><p className="mt-1.5 text-muted-foreground">{answerFor(question)}</p></div>
          <Button size="sm" onClick={continueTour}>Continue tour</Button>
        </div>}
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
