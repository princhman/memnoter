import { Hand, ChevronDown, ChevronLeft, ChevronRight, Pause, Play, MousePointer2, SkipForward, Volume2, VolumeX } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent as ReactPointerEvent } from "react";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { surfaceClass } from "@/components/ui/surface";
import { sections, steps } from "./script";

export function TourPanel({ step, paused, speed, voiceSpeed, muted, container, onWelcome, onJump, onPause, onSpeed, onVoiceSpeed, onMute, onSkip }: {
  step: number;
  paused: boolean;
  speed: number;
  voiceSpeed: number;
  muted: boolean;
  onVoiceSpeed: () => void;
  onMute: () => void;
  container: ComponentProps<typeof ToolButton>["container"];
  onWelcome: () => void;
  onJump: (step: number) => void;
  onPause: () => void;
  onSpeed: () => void;
  onSkip: () => void;
}) {
  const list = useRef<HTMLElement>(null);
  // Before paint, so the app makes room for the panel as it appears.
  useLayoutEffect(() => {
    document.body.toggleAttribute("data-tour", true);
    return () => { document.body.removeAttribute("data-tour"); };
  }, []);
  const current = steps[step];
  const here = sections.find(section => section.steps.includes(current))?.id;
  // Sections open and close without moving the tour. Reaching a section opens
  // it and folds the others, including the one just finished.
  const [opened, setOpened] = useState(() => new Set(here ? [here] : []));
  useEffect(() => {
    if (here) setOpened(new Set([here]));
  }, [here]);
  const toggle = (id: NonNullable<typeof here>) => setOpened(value => {
    const next = new Set(value);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const panel = useRef<HTMLDivElement>(null);
  // Toasts share the bottom-right corner: lift the panel above them.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Also the PDF viewer's quote bar, when it reaches under the panel.
        const left = panel.current?.getBoundingClientRect().left ?? window.innerWidth;
        const tops = [...document.querySelectorAll("[data-sonner-toast], .pdf-hint, [data-pdf-quote-controls] > [role=status]")]
          .map(toast => toast.getBoundingClientRect()).filter(box => box.height && box.right > left - 8).map(box => box.top);
        const lift = tops.length ? Math.max(0, window.innerHeight - Math.min(...tops) - 4) : 0;
        panel.current?.style.setProperty("--tour-toasts", `${lift}px`);
      });
    };
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-expanded", "data-removed", "style", "class"] });
    window.addEventListener("resize", measure);
    measure();
    return () => { observer.disconnect(); window.removeEventListener("resize", measure); cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: "nearest" });
  }, [step]);
  // Fade an edge only while there are rows past it.
  useEffect(() => {
    const nav = list.current;
    if (!nav) return;
    const update = () => {
      nav.toggleAttribute("data-more-above", nav.scrollTop > 1);
      nav.toggleAttribute("data-more-below", nav.scrollTop + nav.clientHeight < nav.scrollHeight - 1);
    };
    const resize = new ResizeObserver(update);
    resize.observe(nav);
    for (const child of nav.children) resize.observe(child);
    nav.addEventListener("scroll", update, { passive: true });
    update();
    return () => { resize.disconnect(); nav.removeEventListener("scroll", update); };
  }, [opened]);

  // Drag the panel by any spot that is not a control, to uncover what is
  // under it. It stays inside the window.
  const drag = useRef<{ x: number; y: number; dx: number; dy: number; pointer: number } | undefined>(undefined);
  const offset = useRef({ dx: 0, dy: 0 });
  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as Element).closest("button, a, input")) return;
    drag.current = { x: event.clientX, y: event.clientY, ...offset.current, pointer: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.dataset.dragging = "";
    event.preventDefault();
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = drag.current, element = event.currentTarget;
    if (!from || from.pointer !== event.pointerId) return;
    let dx = from.dx + event.clientX - from.x, dy = from.dy + event.clientY - from.y;
    const box = element.getBoundingClientRect();
    const left = box.left - offset.current.dx, top = box.top - offset.current.dy;
    dx = Math.min(Math.max(dx, 8 - left), window.innerWidth - 8 - box.width - left);
    dy = Math.min(Math.max(dy, 8 - top), window.innerHeight - 8 - box.height - top);
    offset.current = { dx, dy };
    element.style.setProperty("--tour-drag-x", `${dx}px`);
    element.style.setProperty("--tour-drag-y", `${dy}px`);
  };
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    delete event.currentTarget.dataset.dragging;
  };

  return <div className={`tour-panel ${surfaceClass}`} ref={panel}
    onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
    <div className="tour-grip" aria-hidden="true" />
    <div className="flex items-center justify-between">
      <ToolButton container={container} label="Previous step" hint="←" aria-keyshortcuts="ArrowLeft" disabled={step === 0}
        onClick={() => onJump(step - 1)}><ChevronLeft /></ToolButton>
      <ToolButton container={container} label={paused ? "Play" : "Pause"} hint="Space" aria-keyshortcuts="Space"
        onClick={onPause}>{paused ? <Play /> : <Pause />}</ToolButton>
      <ToolButton container={container} label="Next step" hint="→" aria-keyshortcuts="ArrowRight" disabled={step === steps.length - 1}
        onClick={() => onJump(step + 1)}><ChevronRight /></ToolButton>
      <ToolButton container={container} label="Skip tour" onClick={onSkip}><SkipForward /></ToolButton>
    </div>
    {/* Voice: mute and its speed, beside the speaker. Then the cursor's speed. */}
    <div className="flex items-center gap-1">
      <ToolButton container={container} label={muted ? "Unmute voiceover" : "Mute voiceover"} aria-pressed={muted}
        onClick={onMute}>{muted ? <VolumeX /> : <Volume2 />}</ToolButton>
      <Button variant="ghost" size="xs" className="w-10 justify-center tabular-nums" disabled={muted}
        title="Voice speed" aria-label={`Voice speed ${voiceSpeed}×. Cycle voice speed`} onClick={onVoiceSpeed}>{voiceSpeed}×</Button>
      <Button variant="ghost" size="xs" className="ml-auto w-14 justify-center gap-1 tabular-nums"
        title="Action speed" aria-label={`Action speed ${speed}×. Cycle action speed`} onClick={onSpeed}>
        <MousePointer2 aria-hidden="true" />{speed}×</Button>
    </div>
    <nav className="tour-sections" aria-label="Tour sections" ref={list}>
      <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onWelcome}>
        <Hand aria-hidden="true" />Welcome
      </Button>
      {sections.map(({ id, title, icon: Icon, steps: inside }) => {
        const open = opened.has(id);
        return <div key={id}>
          <div className="flex items-center gap-0.5">
            <Button variant={id === here ? "pressed" : "ghost"} size="sm" className="min-w-0 flex-1 justify-start"
              onClick={() => onJump(steps.indexOf(inside[0]))}>
              <Icon aria-hidden="true" /><span className="truncate">{title}</span>
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={`${open ? "Hide" : "Show"} ${title} steps`} aria-expanded={open}
              onClick={() => toggle(id)}>
              {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
            </Button>
          </div>
          {open && <div className="flex flex-col">
            {inside.map(item => <Button key={item.id} variant="ghost" size="xs"
              className="w-full justify-start pl-7 font-normal aria-[current=step]:bg-accent aria-[current=step]:text-link"
              aria-current={item === current ? "step" : undefined} onClick={() => onJump(steps.indexOf(item))}>
              <span className="truncate">{item.title}</span>
            </Button>)}
          </div>}
        </div>;
      })}
    </nav>
  </div>;
}
