import { Hand, ChevronDown, ChevronLeft, ChevronRight, Pause, Play, SkipForward } from "lucide-react";
import { useEffect, useRef, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { ToolButton } from "@/components/ui/tool-button";
import { surfaceClass } from "@/components/ui/surface";
import { sections, steps } from "./script";

export function TourPanel({ step, paused, speed, container, onWelcome, onJump, onPause, onSpeed, onSkip }: {
  step: number;
  paused: boolean;
  speed: number;
  container: ComponentProps<typeof ToolButton>["container"];
  onWelcome: () => void;
  onJump: (step: number) => void;
  onPause: () => void;
  onSpeed: () => void;
  onSkip: () => void;
}) {
  const list = useRef<HTMLElement>(null);
  const current = steps[step];
  const panel = useRef<HTMLDivElement>(null);
  // Toasts share the bottom-right corner: lift the panel above them.
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const tops = [...document.querySelectorAll("[data-sonner-toast]")]
          .map(toast => toast.getBoundingClientRect()).filter(box => box.height).map(box => box.top);
        const lift = tops.length ? Math.max(0, window.innerHeight - Math.min(...tops) - 4) : 0;
        panel.current?.style.setProperty("--tour-toasts", `${lift}px`);
      });
    };
    const observer = new MutationObserver(measure);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-expanded", "data-removed", "style"] });
    measure();
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);
  useEffect(() => {
    list.current?.querySelector('[aria-current="step"]')?.scrollIntoView({ block: "nearest" });
  }, [step]);

  return <div className={`tour-panel ${surfaceClass}`} ref={panel}>
    <div className="flex items-center justify-between">
      <ToolButton container={container} label="Previous step" hint="←" aria-keyshortcuts="ArrowLeft" disabled={step === 0}
        onClick={() => onJump(step - 1)}><ChevronLeft /></ToolButton>
      <ToolButton container={container} label={paused ? "Play" : "Pause"} hint="Space" aria-keyshortcuts="Space"
        onClick={onPause}>{paused ? <Play /> : <Pause />}</ToolButton>
      <ToolButton container={container} label="Next step" hint="→" aria-keyshortcuts="ArrowRight" disabled={step === steps.length - 1}
        onClick={() => onJump(step + 1)}><ChevronRight /></ToolButton>
      <Button variant="ghost" size="xs" className="w-10 justify-center tabular-nums" title="Playback speed" aria-label={`Playback speed ${speed}×. Cycle speed`}
        onClick={onSpeed}>{speed}×</Button>
      <ToolButton container={container} label="Skip tour" onClick={onSkip}><SkipForward /></ToolButton>
    </div>
    <nav className="tour-sections" aria-label="Tour sections" ref={list}>
      <Button variant="ghost" size="sm" className="w-full justify-start" onClick={onWelcome}>
        <Hand aria-hidden="true" />Welcome
      </Button>
      {sections.map(({ id, title, icon: Icon, steps: inside }) => {
        const open = inside.includes(current);
        return <div key={id}>
          <Button variant={open ? "pressed" : "ghost"} size="sm" className="w-full justify-start" aria-expanded={open}
            onClick={() => onJump(steps.indexOf(inside[0]))}>
            <Icon aria-hidden="true" />{title}
            {open ? <ChevronDown aria-hidden="true" className="ml-auto" /> : <ChevronRight aria-hidden="true" className="ml-auto" />}
          </Button>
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
