import type { Editor } from "@tiptap/core";
import { flushCardSyncs } from "@/lib/card-sync";
import { beginOnboardingModule, isOnboardingModule } from "@/lib/onboarding";

type Point = { x: number; y: number };

export function tourClock(signal: AbortSignal, playback: () => { paused: boolean; speed: number }) {
  return (duration: number, draw?: (fraction: number) => void) => new Promise<void>((resolve, reject) => {
    let elapsed = 0;
    let frame = 0;
    let previous = performance.now();
    const abort = () => {
      cancelAnimationFrame(frame);
      reject(signal.reason);
    };
    const tick = (now: number) => {
      const { paused, speed } = playback();
      if (!paused) {
        elapsed += Math.max(0, now - previous) * speed;
        draw?.(Math.min(1, elapsed / duration));
        if (elapsed >= duration) {
          signal.removeEventListener("abort", abort);
          resolve();
          return;
        }
      }
      previous = now;
      frame = requestAnimationFrame(tick);
    };
    if (signal.aborted) abort();
    else {
      signal.addEventListener("abort", abort, { once: true });
      frame = requestAnimationFrame(tick);
    }
  });
}

export function visible<T extends HTMLElement = HTMLElement>(selector: string, text?: string) {
  return [...document.querySelectorAll<T>(selector)].find(element =>
    element.getClientRects().length && getComputedStyle(element).visibility !== "hidden" &&
    (text === undefined || element.textContent?.trim() === text));
}

const buttonNamed = (name: string) => visible<HTMLButtonElement>(`button[aria-label="${name}"]`) ?? visible<HTMLButtonElement>("button", name);
const tourReview = "[data-onboarding-review]";
const nameDialog = '[data-slot="dialog-content"]';
const noteLine = "Every living thing is made of cells.";
const cardLine = "Mitochondria :: the powerhouse of the cell";
const clozeLine = "Plants make sugar by photosynthesis.";
const hiddenWord = "photosynthesis";

type Walkthrough = {
  wait: ReturnType<typeof tourClock>;
  step: (progress: number, caption: string) => void;
  signal: AbortSignal;
  cursor: HTMLElement;
  ripple: HTMLElement;
  caption: HTMLElement;
  returnHref: string;
  sidebarOpen: boolean;
  reduced: boolean;
  editor: () => { editor: Editor; id: string } | undefined;
  navigate: (where: "review" | "settings", id?: string) => Promise<void>;
};

export async function runWalkthrough({ wait, signal, step, cursor, ripple, caption, returnHref, sidebarOpen, reduced, editor, navigate }: Walkthrough) {
  let point = { x: window.innerWidth * 0.64, y: window.innerHeight * 0.44 };
  let pointer = point;
  let destination: DOMRect | undefined;
  let captionSize = { width: 0, height: 0 };
  function placeCaption({ x, y }: Point) {
    const { width, height } = captionSize;
    const inset = 8;
    const gap = 26;
    const maxX = window.innerWidth - width - inset;
    const maxY = window.innerHeight - height - inset;
    const beside = Math.max(inset, Math.min(y - height / 2, maxY));
    const centered = Math.max(inset, Math.min(x - width / 2, maxX));
    const right = { x: x + gap, y: beside };
    const left = { x: x - gap - width, y: beside };
    const candidates = [
      ...(cursor.dataset.beam === "true" ? [left, right] : [right, left]),
      { x: centered, y: y + gap },
      { x: centered, y: y - gap - height },
    ];
    const position = candidates.find(({ x, y }) =>
      x >= inset && x <= maxX && y >= inset && y <= maxY &&
      (!destination || x + width <= destination.left || x >= destination.right ||
        y + height <= destination.top || y >= destination.bottom));
    caption.toggleAttribute("data-positioned", !!position);
    if (position) caption.style.transform = `translate(${position.x}px, ${position.y}px)`;
  }
  function place({ x, y }: Point) {
    pointer = { x, y };
    cursor.style.transform = `translate(${x - 4}px, ${y - 3}px)`;
    placeCaption({ x, y });
  }
  const captionObserver = new ResizeObserver(() => {
    captionSize = { width: caption.offsetWidth, height: caption.offsetHeight };
    placeCaption(pointer);
  });
  captionObserver.observe(caption);
  window.addEventListener("resize", () => placeCaption(pointer), { signal });
  signal.addEventListener("abort", () => captionObserver.disconnect(), { once: true });
  async function until<T>(read: () => T | undefined | false, missing: string): Promise<T> {
    for (let tries = 0; tries < 125; tries++) {
      const result = read();
      if (result) return result;
      await wait(80);
    }
    throw new Error(`Could not open ${missing}.`);
  }
  async function move(target: HTMLElement | Point, beam = false, xFraction = 0.5) {
    const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : undefined;
    destination = rect;
    const end = rect ? { x: rect.left + rect.width * xFraction, y: rect.top + rect.height / 2 } : target as Point;
    const start = point;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    const bend = Math.min(80, distance * 0.18) / (distance || 1);
    const control = { x: (start.x + end.x) / 2 - dy * bend, y: (start.y + end.y) / 2 + dx * bend };
    cursor.dataset.beam = String(beam);
    if (!reduced) await wait(Math.max(380, Math.min(950, distance * 1.3)), fraction => {
      const t = 1 - (1 - fraction) ** 3;
      const u = 1 - t;
      place({ x: u * u * start.x + 2 * u * t * control.x + t * t * end.x, y: u * u * start.y + 2 * u * t * control.y + t * t * end.y });
    });
    point = end;
    place(point);
  }
  async function click(act: () => void) {
    if (!reduced) {
      ripple.style.transform = `translate(${point.x - 14}px, ${point.y - 14}px)`;
      ripple.animate([{ scale: 0.3, opacity: 0.45 }, { scale: 1.45, opacity: 0 }], {
        duration: 420, easing: "cubic-bezier(0.23, 1, 0.32, 1)",
      });
    }
    await wait(130);
    act();
    await wait(140);
  }
  async function type(text: string, insert: (text: string) => void, delay = 45) {
    if (reduced) {
      insert(text);
      return;
    }
    for (const character of text) {
      insert(character);
      await wait(delay + (character === " " ? 25 : 0) + (".,:".includes(character) ? 80 : 0));
    }
  }

  place(point);
  cursor.dataset.visible = "";
  await wait(500);
  step(1, "A module holds the notes for one subject.");
  const newModule = await until(() =>
    [...document.querySelectorAll<HTMLButtonElement>("main button")].find(button =>
      button.textContent?.startsWith("New module") && button.getClientRects().length) ?? buttonNamed("Add module"),
  "New module");
  await move(newModule, false, 0.3);
  beginOnboardingModule(returnHref, sidebarOpen);
  await click(() => newModule.click());
  if (newModule.getAttribute("aria-label") === "Add module") {
    const menuItem = await until(() => visible('[role="menuitem"]', "New module"), "the module menu");
    await move(menuItem);
    await click(() => menuItem.click());
  }
  const input = await until(() => visible<HTMLInputElement>(`${nameDialog} input`), "the module name field");
  await move(input, true, 0.13);
  let title = "";
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await type("Biology", character => {
    title += character;
    setValue.call(input, title);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, 85);
  const create = await until(() => {
    const button = visible<HTMLButtonElement>(`${nameDialog} button[type="submit"]`, "Create");
    return !button?.disabled && button;
  }, "the Create button");
  await move(create);
  await click(() => create.click());
  const demo = await until(editor, "the tour note");
  const note = demo.editor;
  function activeNote() {
    if (editor()?.editor !== note || !isOnboardingModule(demo.id)) {
      throw new Error("Could not confirm the temporary module.");
    }
    return note;
  }
  const noteElement = activeNote().view.dom;
  const firstLine = await until(() => noteElement.querySelector("p") ?? undefined, "the note editor");

  step(2, "Write notes the way you always do.");
  await move(firstLine, true, 0.01);
  await click(() => activeNote().commands.focus("start"));
  async function addHeading(title: string) {
    activeNote().commands.setHeading({ level: 1 });
    await type(title, text => activeNote().commands.insertContent(text));
    activeNote().commands.enter();
    const caret = note.view.coordsAtPos(note.state.selection.to);
    await move({ x: caret.left, y: (caret.top + caret.bottom) / 2 }, true);
  }
  await addHeading("Cell structure");
  await type(noteLine, text => activeNote().commands.insertContent(text), 38);
  await wait(650);

  step(3, "Type :: between a question and its answer. That line becomes a card.");
  activeNote().commands.enter();
  await addHeading("Recall practice");
  await type(cardLine, text => activeNote().commands.insertContent(text), 54);
  await wait(1700);

  step(4, "Select a word and choose Cloze. Review asks you to recall it.");
  activeNote().commands.enter();
  await type(clozeLine, text => activeNote().commands.insertContent(text), 38);
  const to = note.state.selection.to - 1;
  const from = to - hiddenWord.length;
  const start = note.view.coordsAtPos(from);
  const end = note.view.coordsAtPos(to);
  await move({ x: start.left, y: (start.top + start.bottom) / 2 }, true);
  activeNote().commands.setTextSelection({ from, to });
  await move({ x: end.left, y: (end.top + end.bottom) / 2 }, true);
  const cloze = visible('button[aria-label="Cloze"]');
  if (cloze) await move(cloze);
  await click(() => activeNote().commands.makeCloze());
  await flushCardSyncs();
  await wait(1450);

  step(5, "Review shows each card when it is due.");
  const reviewTarget = await until(() => visible('a[href^="/review?module="]', "Review") ??
    [...document.querySelectorAll<HTMLElement>('a[href^="/review?module="]')].find(link => link.textContent?.startsWith("Review")), "the module’s Review button");
  await move(reviewTarget);
  await click(() => { void navigate("review", demo.id); });
  const startReview = await until(() => buttonNamed("Review today’s cards"), "today’s cards");
  await move(startReview);
  await click(() => startReview.click());

  for (let index = 0; index < 2; index++) {
    step(5, "Try to answer in your head, then check.");
    const show = await until(() => [...document.querySelectorAll<HTMLButtonElement>(`${tourReview} button`)]
      .find(button => button.textContent?.startsWith("Show answer") && button.getClientRects().length > 0), "Show answer");
    await move(show);
    await wait(450);
    await click(() => { if (show.closest(tourReview)) show.click(); });
    await wait(850);

    step(5, "Tell it how well you remembered. That sets the next review.");
    const good = await until(() => [...document.querySelectorAll<HTMLButtonElement>(`${tourReview} button`)]
      .find(button => !button.disabled && button.textContent?.startsWith("Good") && button.getClientRects().length > 0), "the Good grade");
    await move(good);
    await wait(400);
    await click(() => { if (good.closest(tourReview)) good.click(); });
    await wait(1250);
  }

  await until(() => visible(`${tourReview} p`, "You reviewed 2 cards."), "the review summary");

  step(6, "Your notes are stored on this device. You can turn on sync in Settings.");
  const settings = await until(() => visible('a[aria-label="Settings"]'), "Settings");
  await move(settings);
  await click(() => { void navigate("settings"); });
  const sync = await until(() => visible("#settings-section-sync-backups h2"), "Sync & backups");
  await move(sync);
  await wait(2600);
  step(7, "");
}
