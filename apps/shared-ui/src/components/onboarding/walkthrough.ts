import type { Editor } from "@tiptap/core";
import { openTodoCapture } from "@/components/todo/open-capture";
import { settingsCopy } from "@/components/settings/settings-copy";
import { newDocumentLabels } from "@/components/add-pdf";
import { requestOcclusion } from "@/lib/occlusion-request";
import { captureTodoPlace } from "@/lib/todo-source";
import { flushCardSyncs } from "@/lib/card-sync";
import { beginOnboardingModule, isOnboardingModule, restoreTourAgent } from "@/lib/onboarding";
import { agentSettings, setAgentPanel, setAgentSettings } from "@/lib/agent/settings";
import { action } from "@/lib/shortcuts";
import { replayFor, steps, type StepId } from "./script";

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

export const tourKeys = new WeakSet<KeyboardEvent>();

export function sendTourKey(target: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  tourKeys.add(event);
  target.dispatchEvent(event);
}

function diagram() {
  const canvas = document.createElement("canvas");
  canvas.width = 360;
  canvas.height = 180;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#f6f8fa";
  ctx.fillRect(0, 0, 360, 180);
  ctx.fillStyle = "#c9e6df";
  ctx.strokeStyle = "#397d71";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(107, 89, 82, 62, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#7ab6aa";
  ctx.beginPath();
  ctx.arc(107, 89, 25, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(132, 89);
  ctx.lineTo(211, 89);
  ctx.stroke();
  ctx.fillStyle = "#173c37";
  ctx.font = "600 22px system-ui";
  ctx.fillText("Nucleus", 226, 97);
  return new Promise<File>((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(new File([blob], "Cell diagram.png", { type: "image/png" }));
    else reject(new Error("Could not draw the cell diagram."));
  }));
}

type Walkthrough = {
  wait: ReturnType<typeof tourClock>;
  step: (step: number) => void;
  startAt: number;
  /** Survives jumps: the tour module and the steps already shown in it. */
  session: TourSession;
  signal: AbortSignal;
  cursor: HTMLElement;
  subtitle: HTMLElement;
  returnHref: string;
  sidebarOpen: boolean;
  reduced: boolean;
  editor: () => { editor: Editor; id: string } | undefined;
  navigate: (where: "note" | "review" | "settings" | "files", id?: string) => Promise<void>;
};

export type TourSession = { module?: string; done: Set<StepId> };

// Steps that work in the open note.
const inNote = new Set<StepId>(["headings", "insert", "card", "cloze", "group", "latex", "occlusion"]);

export async function runWalkthrough({
  wait: play, signal, step, startAt, session, cursor, subtitle, returnHref, sidebarOpen,
  reduced: prefersReduced, editor, navigate,
}: Walkthrough) {
  let reduced = prefersReduced;
  let replaying = false;
  let spent = 0;
  const wait: typeof play = async (duration, draw) => {
    signal.throwIfAborted();
    if (replaying) return;
    await play(duration, draw);
    spent += duration;
  };
  let point = { x: window.innerWidth * 0.5, y: window.innerHeight * 0.44 };

  function place(at: Point) {
    cursor.style.transform = `translate(${at.x - 4}px, ${at.y - 3}px)`;
  }

  // Subtitles never cover the action: they move to the top edge while it happens
  // near the bottom, and back once it is near the top.
  const subtitleZone = 150;
  function clearSubtitle(top: number, bottom: number) {
    const atTop = "top" in subtitle.dataset;
    const covers = atTop ? top < subtitleZone : bottom > window.innerHeight - subtitleZone;
    if (!covers || (atTop ? bottom > window.innerHeight - subtitleZone : top < subtitleZone)) return;
    const flip = () => { if (atTop) delete subtitle.dataset.top; else subtitle.dataset.top = ""; };
    if (reduced || !subtitle.textContent) return flip();
    subtitle.getAnimations().forEach(animation => animation.finish());
    const out = subtitle.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, easing: "ease-out", fill: "forwards" });
    out.onfinish = () => {
      flip();
      out.cancel();
      subtitle.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
    };
  }

  async function until<T>(read: () => T | undefined | false, missing: string, finishAction = false): Promise<T> {
    for (let tries = 0; tries < 250; tries++) {
      if (!finishAction) signal.throwIfAborted();
      const result = read();
      if (result) {
        signal.throwIfAborted();
        return result;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw new Error(`Could not open ${missing}.`);
  }

  // A hand reaching for a target: longer for farther ones, along a slight arc,
  // picking up speed and settling gently.
  async function move(
    target: HTMLElement | Point, beam = false, xFraction = 0.5,
    drag?: (point: Point) => void,
  ) {
    const rect = target instanceof HTMLElement ? target.getBoundingClientRect() : undefined;
    const end = rect ? { x: rect.left + rect.width * xFraction, y: rect.top + rect.height / 2 } : target as Point;
    clearSubtitle(rect ? rect.top : end.y - 12, rect ? rect.bottom : end.y + 12);
    const start = point;
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const distance = Math.hypot(dx, dy);
    const bend = drag ? 0 : Math.min(46, distance * 0.09) / (distance || 1);
    const control = { x: (start.x + end.x) / 2 - dy * bend, y: (start.y + end.y) / 2 + dx * bend };
    cursor.dataset.beam = String(beam);
    delete cursor.dataset.typing;
    if (reduced) drag?.(end);
    else await wait(Math.min(1600, 420 + 230 * Math.log2(distance / 40 + 1)), fraction => {
      const f = fraction ** 0.85;
      const t = f * f * f * (10 - 15 * f + 6 * f * f);
      const u = 1 - t;
      const at = { x: u * u * start.x + 2 * u * t * control.x + t * t * end.x, y: u * u * start.y + 2 * u * t * control.y + t * t * end.y };
      place(at);
      drag?.(at);
    });
    point = end;
    place(point);
  }
  async function click(act: () => void, settle = true) {
    await wait(280);
    cursor.dataset.pressed = "";
    try { await wait(130); }
    finally { delete cursor.dataset.pressed; }
    signal.throwIfAborted();
    act();
    if (settle) await wait(380);
  }
  async function type(text: string, insert: (text: string) => void) {
    if (reduced) {
      insert(text);
      return;
    }
    // Like the system pointer, the cursor hides while typing and returns on the next move.
    cursor.dataset.typing = "";
    for (const character of text) {
      insert(character);
      const caretBox = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0).getBoundingClientRect() : undefined;
      if (caretBox?.height) clearSubtitle(caretBox.top, caretBox.bottom);
      await wait(55 + Math.random() * 70 + (character === " " ? 45 : 0) + (".,:?".includes(character) ? 180 : 0));
    }
  }

  function button(name: string) {
    return until(() => buttonNamed(name), name);
  }
  function sidebar(name: string) {
    return until(() => [...document.querySelectorAll<HTMLButtonElement>("button, a")]
      .find(element => !element.closest(".tour-overlay") && element.getClientRects().length &&
        (element.textContent?.trim() === name || element.querySelector(":scope > span")?.textContent === name)), name);
  }
  async function activate(target: HTMLElement, act = () => target.click()) {
    await move(target);
    await click(act);
  }
  async function typeIn(input: HTMLInputElement, text: string) {
    let value = "";
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await type(text, part => {
      if (document.activeElement !== input) input.focus({ preventScroll: true });
      value += part;
      setValue.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function show(selector: string, missing: string) {
    const element = await until(() => visible(selector), missing);
    element.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" });
    await wait(reduced ? 0 : 450);
    await move(element);
    return element;
  }
  async function settings(section: string) {
    if (location.pathname !== "/settings") {
      const link = await until(() => visible('a[aria-label="Settings"]'), "Settings");
      await activate(link, () => { void navigate("settings"); });
    }
    await activate(await until(() => visible(`#settings-nav-${section}`), "that settings section"));
  }

  function activeNote() {
    const current = editor();
    if (!current || current.id !== session.module || !isOnboardingModule(current.id)) {
      throw new Error("Could not confirm the temporary module.");
    }
    return current.editor;
  }
  function moduleId() {
    if (!session.module || !isOnboardingModule(session.module)) throw new Error("Could not find the temporary module.");
    return session.module;
  }
  async function openNote() {
    await navigate("note", moduleId());
    await until(() => {
      const current = editor();
      return current?.id === session.module && current?.editor.view.dom.getClientRects().length;
    }, "the tour note");
    await wait(350);
  }
  function insert(text: string) {
    // Keep focus in the note, so the caret follows each character even after a panel click.
    activeNote().chain().focus(undefined, { scrollIntoView: false }).insertContent(text).scrollIntoView().run();
  }
  async function caret() {
    const note = activeNote();
    const at = note.view.coordsAtPos(note.state.selection.to);
    await move({ x: at.left, y: (at.top + at.bottom) / 2 }, true);
  }
  // Puts the caret on an empty line at the end of the note.
  async function newLine() {
    const note = activeNote();
    const last = note.state.doc.lastChild;
    if (!(last?.type.name === "paragraph" && !last.content.size)) {
      note.commands.insertContentAt(note.state.doc.content.size, { type: "paragraph" });
    }
    note.commands.focus("end");
    await caret();
  }
  async function heading(title: string) {
    activeNote().commands.setHeading({ level: 1 });
    await type(title, insert);
    activeNote().commands.enter();
    await caret();
  }
  const gradeButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`${tourReview} button`)]
    .find(button => !button.disabled && button.textContent?.startsWith(label) && button.getClientRects().length);
  const showButton = () => gradeButton("Show answer") ?? gradeButton("Show next item");

  const actions: Record<StepId, () => Promise<void>> = {
    module: async () => {
      const newModule = await until(() =>
        [...document.querySelectorAll<HTMLButtonElement>("main button")].find(button =>
          button.textContent?.startsWith("New module") && button.getClientRects().length) ?? buttonNamed("Add module"),
      "New module");
      await beginOnboardingModule(returnHref, sidebarOpen, signal);
      await activate(newModule);
      if (newModule.getAttribute("aria-label") === "Add module") {
        await activate(await until(() => visible('[role="menuitem"]', "New module"), "the module menu"));
      }
      const input = await until(() => visible<HTMLInputElement>(`${nameDialog} input`), "the module name field");
      await move(input, true, 0.13);
      await typeIn(input, "Biology");
      const create = await until(() => {
        const button = visible<HTMLButtonElement>(`${nameDialog} button[type="submit"]`, "Create");
        return !button?.disabled && button;
      }, "the Create button");
      await activate(create);
      session.module = (await until(editor, "the tour note")).id;
    },
    headings: async () => {
      const firstLine = await until(() => activeNote().view.dom.querySelector("p") ?? undefined, "the note editor");
      await move(firstLine, true, 0.01);
      await click(() => activeNote().commands.focus("start"));
      await heading("Cell structure");
      await type(noteLine, insert);
    },
    insert: async () => {
      await newLine();
      await type("/tab", insert);
      const table = await until(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(option => option.textContent?.startsWith("Table") && option.getClientRects().length), "the insert menu");
      await wait(900);
      await activate(table);
      await until(() => activeNote().isActive("table"), "the table");
      for (const [index, cell] of ["Part", "Job", "", "Nucleus", "Holds DNA"].entries()) {
        if (index) activeNote().commands.goToNextCell();
        if (cell) await type(cell, insert);
      }
    },
    card: async () => {
      await newLine();
      await heading("Recall practice");
      await type(cardLine, insert);
    },
    cloze: async () => {
      await newLine();
      await type(clozeLine, insert);
      const note = activeNote();
      const to = note.state.selection.to - 1;
      const from = to - hiddenWord.length;
      const start = note.view.coordsAtPos(from);
      await move({ x: start.left, y: (start.top + start.bottom) / 2 }, true);
      note.commands.setTextSelection({ from, to });
      await caret();
      const cloze = visible('button[aria-label="Cloze"]');
      if (cloze) await move(cloze);
      await click(() => {
        activeNote().commands.makeCloze();
        activeNote().commands.focus("end");
      });
    },
    group: async () => {
      await newLine();
      if (!activeNote().commands.insertGroupCard("list")) throw new Error("Could not make the list card.");
      await type("Stages of cell division", insert);
      activeNote().commands.enterGroupAnswer();
      await caret();
      for (const [index, item] of ["Prophase", "Metaphase", "Anaphase"].entries()) {
        if (index) activeNote().commands.splitListItem("listItem");
        await type(item, insert);
      }
    },
    latex: async () => {
      await newLine();
      await type("Microscope magnification: $M = 10 \\times 40 = 400", text => {
        const { view } = activeNote();
        if (!view.hasFocus()) view.focus();
        const { from, to } = view.state.selection;
        const insertText = () => view.state.tr.insertText(text, from, to).scrollIntoView();
        if (!view.someProp("handleTextInput", handle => handle(view, from, to, text, insertText))) {
          view.dispatch(insertText());
        }
      });
      const { view } = activeNote();
      const { from, to } = view.state.selection;
      if (!view.someProp("handleTextInput", handle => handle(view, from, to, "$", () => view.state.tr.insertText("$")))) {
        throw new Error("Could not render the inline equation.");
      }
    },
    occlusion: async () => {
      const file = await diagram();
      signal.throwIfAborted();
      await newLine();
      const note = activeNote();
      const data = new DataTransfer();
      data.items.add(file);
      requestOcclusion(note);
      const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
      if (!note.view.someProp("handlePaste", handle => handle(note.view, paste, note.state.selection.content()))) {
        throw new Error("Could not paste the tour picture.");
      }
      const frame = await until(() => {
        const element = visible(".occlusion-frame");
        const image = element?.querySelector("img");
        return image?.naturalWidth ? element : undefined;
      }, "the image occlusion editor");
      await wait(400);
      const rect = frame.getBoundingClientRect();
      const at = (x: number, y: number) => ({ x: rect.left + rect.width * x, y: rect.top + rect.height * y });
      const start = at(0.61, 0.42);
      const end = at(0.9, 0.59);
      const dispatch = (type: string, point: Point, buttons: number) => frame.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
        clientX: point.x, clientY: point.y, buttons, button: type === "pointermove" ? -1 : 0,
      }));
      await move(start);
      await wait(250);
      // Synthetic pointers are dispatched directly to the frame, so there
      // is no native pointer for the browser to capture.
      const capture = frame.setPointerCapture;
      frame.setPointerCapture = () => {};
      try { dispatch("pointerdown", start, 1); }
      finally { frame.setPointerCapture = capture; }
      try {
        await move(end, false, 0.5, point => dispatch("pointermove", point, 1));
        dispatch("pointerup", end, 0);
      } finally {
        if (signal.aborted) dispatch("pointercancel", end, 0);
      }
      await until(() => visible(".occlusion-mask.is-selected"), "the occlusion mask");
      await activate(await button("Save masks"));
      await until(() => !visible(".occlusion-frame"), "the note with its saved mask");
      await flushCardSyncs();
    },
    review: async () => {
      await flushCardSyncs();
      const target = [...document.querySelectorAll<HTMLElement>('a[href^="/review?module="]')]
        .find(link => link.textContent?.startsWith("Review") && link.getClientRects().length) ?? await sidebar("Review");
      await activate(target, () => { void navigate("review", moduleId()); });
      // The module's Review button starts its review straight away; the sidebar's opens the review home first.
      const first = await until(() => showButton() ?? buttonNamed("Review today’s cards"), "the review");
      if (first.textContent?.startsWith("Review today")) await activate(first);
      const answer = await until(showButton, "Show answer");
      await move(answer);
      await wait(900);
      await click(() => answer.click());
    },
    grade: async () => {
      for (let turn = 0; turn < 20; turn++) {
        const next = await until(() =>
          [...document.querySelectorAll(`${tourReview} p`)].some(p => p.textContent?.startsWith("You reviewed"))
          || showButton() || gradeButton("Good"), "the next card");
        if (next === true) return;
        await activate(next);
        await wait(550);
      }
      throw new Error("The review did not finish.");
    },
    statistics: async () => {
      await activate(await sidebar("Review"), () => { void navigate("review", moduleId()); });
      await activate(await button("Statistics"));
      await until(() => location.pathname === "/statistics", "Statistics");
      const chart = await until(() => visible("main h2"), "the charts");
      await move(chart);
    },
    files: async () => {
      await activate(await sidebar("Files"));
      await until(() => location.pathname === "/files", "the Files page");
    },
    documents: async () => {
      await navigate("files", moduleId());
      const create = await button("Create or add files");
      await activate(create);
      for (const label of [newDocumentLabels.docx, newDocumentLabels.pptx, newDocumentLabels.latex]) {
        const item = visible('[role="menuitem"]', label);
        if (item) {
          await move(item);
          await wait(500);
        }
      }
    },
    slides: async () => {
      await navigate("files", moduleId());
      await activate(await button("Create or add files"));
      const presentation = await until(() => visible('[role="menuitem"]', newDocumentLabels.pptx), "New presentation");
      await move(presentation);
      // Let creation finish before a jump can delete its module.
      await click(() => presentation.click(), false);
      await until(() => visible(".presentation-editor"), "the new presentation", true);
    },
    questions: async () => {
      await activate(await sidebar("Questions"));
      await until(() => visible(".questions-all"), "the Questions page");
    },
    lectures: async () => {
      await openNote();
      const record = visible('button[aria-label="Record lecture"]');
      if (record) {
        await move(record);
        return;
      }
      await settings("editor");
      await show(`#${settingsCopy.lecture.id}`, "the lecture recording setting");
    },
    todo: async () => {
      await openNote();
      const note = activeNote();
      note.commands.focus("end");
      await caret();
      const place = captureTodoPlace(note.view.dom);
      if (place.moduleId !== moduleId() || !place.source) throw new Error("Could not link the todo to the tour note.");
      await click(() => openTodoCapture(place));
      const input = await until(() => visible<HTMLInputElement>('input[aria-label="Add a todo"]'), "Add to Todo");
      await move(input, true, 0.12);
      const title = "Sketch a cell from memory";
      await typeIn(input, title);
      await click(() => sendTourKey(input, "Enter"));
      await until(() => !input.closest('[data-slot="dialog-content"][data-open]'), "the closed todo capture");
      await activate(await sidebar("Todo"));
      const todo = await until(() => visible(`[data-todo-row][aria-label="${title}"]`), "the captured todo");
      await move(todo);
    },
    search: async () => {
      await openNote();
      const key = action("palette.open").keys.split("-").pop()!;
      const open = new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true, cancelable: true });
      tourKeys.add(open);
      document.body.dispatchEvent(open);
      const input = await until(() => visible<HTMLInputElement>('input[aria-label="Search modules and commands"]'), "search");
      await move(input, true, 0.1);
      await typeIn(input, "cell");
    },
    agent: async () => {
      await openNote();
      // Restored by the next step, and by cleanup after a reload.
      if (!agentSettings.state.enabled) setAgentSettings({ enabled: true });
      setAgentPanel({ open: false });
      const toggle = await until(() => buttonNamed("Show chat") ?? buttonNamed("Show side panel"), "the chat button");
      await activate(toggle, () => setAgentPanel({ open: true }));
      const panel = await until(() => visible('[aria-label="Agent chat"]'), "the agent chat");
      await move(panel);
    },
    device: async () => {
      await openNote();
      await move(await sidebar("Biology"));
    },
    sync: async () => {
      await settings("sync-backups");
      await show(`#${settingsCopy.sync.id}`, "the sync settings");
    },
    backups: async () => {
      await settings("sync-backups");
      await show(`#${settingsCopy.backups.id}`, "the backups");
    },
    anki: async () => {
      await settings("import-export");
      await show(`#${settingsCopy.importCards.id}`, "card import");
    },
    obsidian: async () => {
      await activate(await button("Add module"));
      const item = await until(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find(item => item.textContent?.trim().startsWith("Import folder")), "Import folder");
      await move(item);
    },
  };

  // Closes what the previous step left on screen for its subtitle.
  async function tidy() {
    visible<HTMLButtonElement>('button[aria-expanded="true"][aria-label="Create or add files"], button[aria-expanded="true"][aria-label="Add module"]')?.click();
    const search = visible<HTMLInputElement>('input[aria-label="Search modules and commands"]');
    if (search) sendTourKey(search, "Escape");
    restoreTourAgent();
  }

  // One line replaces the next with a short fade, so the bar never blinks out.
  function say(line: string) {
    if (reduced || !subtitle.textContent) {
      subtitle.textContent = line;
      return;
    }
    const out = subtitle.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: "ease-out", fill: "forwards" });
    out.onfinish = () => {
      subtitle.textContent = line;
      out.cancel();
      subtitle.animate([{ opacity: 0, translate: "0 4px" }, { opacity: 1, translate: "0 0" }], { duration: 260, easing: "cubic-bezier(0.23, 1, 0.32, 1)" });
    };
  }

  cursor.removeAttribute("data-visible");
  subtitle.textContent = "";
  delete subtitle.dataset.top;
  const replayed = replayFor(startAt);
  for (const [index, { id, subtitle: line }] of steps.entries()) {
    replaying = index < startAt;
    if (replaying && (!replayed.has(id) || session.done.has(id))) continue;
    reduced = prefersReduced || replaying;
    if (!replaying) {
      step(index);
      place(point);
      cursor.dataset.visible = "";
    }
    await tidy();
    if (inNote.has(id)) {
      const current = editor();
      if (!current || current.id !== session.module || !current.editor.view.dom.getClientRects().length) await openNote();
    }
    if (!replaying) say(line);
    spent = 0;
    await actions[id]();
    session.done.add(id);
    // Leave time to read the line, or to hear it once it has a recording.
    await wait(Math.max(1600, 1400 + line.split(" ").length * 340 - spent));
  }
}
