/** A bounded paint slice after input quiet; scrolling uses a shorter delay. */
export function thumbnailQueue() {
  const jobs = new Map<object, { paint: () => void; priority: number }>();
  const pointers = new Set<number>();
  let quietUntil = performance.now() + 150;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame = 0;
  let stopped = false;
  const schedule = () => {
    if (stopped || timer || frame || pointers.size || !jobs.size) return;
    timer = setTimeout(() => {
      timer = undefined;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (stopped) return;
        if (pointers.size || performance.now() < quietUntil) { schedule(); return; }
        const until = performance.now() + 4;
        for (let count = 0; count < 2; count++) {
          if (count && performance.now() >= until) break;
          const next = [...jobs].sort((a, b) => a[1].priority - b[1].priority)[0];
          if (!next) break;
          jobs.delete(next[0]); next[1].paint();
        }
        schedule();
      });
    }, Math.max(0, quietUntil - performance.now()));
  };
  const activity = () => { quietUntil = performance.now() + 150; schedule(); };
  const scroll = () => { quietUntil = Math.max(quietUntil, performance.now() + 70); schedule(); };
  const down = (event: PointerEvent) => { pointers.add(event.pointerId); activity(); };
  const up = (event: PointerEvent) => { pointers.delete(event.pointerId); activity(); };
  const blur = () => { pointers.clear(); activity(); };
  return {
    activate() {
      stopped = false;
      window.addEventListener('pointerdown', down, true);
      window.addEventListener('pointerup', up, true);
      window.addEventListener('pointercancel', up, true);
      window.addEventListener('blur', blur);
      window.addEventListener('keydown', activity, true);
      window.addEventListener('wheel', scroll, { capture: true, passive: true });
      window.addEventListener('scroll', scroll, { capture: true, passive: true });
      // HTML drag and drop can suppress pointerup.
      window.addEventListener('dragend', blur, true);
      schedule();
    },
    enqueue(key: object, paint: () => void, priority: number) { jobs.set(key, { paint, priority }); schedule(); },
    cancel(key: object) { jobs.delete(key); },
    dispose() {
      stopped = true; jobs.clear(); clearTimeout(timer); cancelAnimationFrame(frame);
      timer = undefined; frame = 0; pointers.clear();
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', activity, true);
      window.removeEventListener('wheel', scroll, true);
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('dragend', blur, true);
    },
  };
}
