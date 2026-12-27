import type { Editor, JSONContent } from "@tiptap/core";
import { openTodoCapture } from "@/components/todo/open-capture";
import { settingsCopy } from "@/components/settings/settings-copy";
import { captureTodoPlace } from "@/lib/todo-source";
import { flushCardSyncs } from "@/lib/card-sync";
import { addDocumentBytes, listDocuments } from "@/lib/documents";
import { outline } from "@/lib/outline";
import { pdfQuoteStore } from "@/lib/pending-pdf-quote";
import { bankKey, bankQuery, questionSource, type Bank } from "@/lib/question-bank";
import { queryClient } from "@/lib/query-client";
import { sectionFocusKey } from "@/lib/section-focus";
import { requestStudyMore } from "@/lib/study-more";
import { documentsKey } from "@/lib/use-documents";
import { cellSlides, handout, labNotes, pastPaper, pastPaperName, pastPaperQuestion, pdfName, pdfQuote, presentationName, wordName } from "./demo-files";
import { beginOnboardingModule, isOnboardingModule, restoreTourAgent } from "@/lib/onboarding";
import { beginTourChat, chat, restore, shownAgent } from "@/lib/agent/chat";
import { checkSetup } from "@/lib/agent/setup";
import { checkAccount } from "@/lib/agent/sign-in";
import { agentSettings, setAgentSettings } from "@/lib/agent/settings";
import { action, formatKeys } from "@/lib/shortcuts";
import { IS_MAC } from "@/lib/platform";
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
const noteLine = "The cell membrane controls what gets in and out.";
const organelles = "Organelles";
const lectureTitle = "Lecture 3: The cell";
// Pasted from lecture slides, the way most notes start.
const structurePaste = `<p>Every cell has a membrane, cytoplasm and genetic material.</p>
<h3>Two kinds of cell</h3>
<ul>
<li><p><strong>Prokaryotic</strong>: no nucleus, the DNA floats in the cytoplasm. Bacteria and archaea, usually 1–10 µm.</p></li>
<li><p><strong>Eukaryotic</strong>: DNA sits inside a nucleus, with membrane-bound organelles. Plants, animals and fungi, usually 10–100 µm.</p></li>
</ul>
<h3>Cell theory</h3>
<p>Schleiden and Schwann (1839): all living things are made of cells, and new cells only come from existing ones.</p>`;
const organellesPaste = `<ul>
<li><p><strong>Ribosomes</strong> build proteins from amino acids, following instructions copied from DNA.</p></li>
<li><p><strong>Endoplasmic reticulum</strong>: the rough ER is studded with ribosomes and folds proteins; the smooth ER makes lipids.</p></li>
<li><p><strong>Golgi apparatus</strong> sorts and packages proteins, then ships them in vesicles.</p></li>
<li><p><strong>Chloroplasts</strong> (plants only) capture light energy.</p></li>
</ul>`;
const cardLine = "What do mitochondria do? :: Release energy from nutrients";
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
  bankEnabled: () => boolean;
  navigate: (where: "note" | "review" | "settings" | "files" | "questions", id?: string) => Promise<void>;
};

// `snapshots` holds the note as it was before each step, so going back undoes later steps.
export type TourSession = { module?: string; done: Set<StepId>; snapshots: Map<StepId, JSONContent> };

// Steps that work in the open note.
const inNote = new Set<StepId>(["headings", "contents", "focus", "format", "insert", "code", "image", "card", "cloze", "group", "latex", "occlusion"]);

export async function runWalkthrough({
  wait: play, signal, step, startAt, session, cursor, subtitle, returnHref, sidebarOpen,
  reduced: prefersReduced, editor, bankEnabled, navigate,
}: Walkthrough) {
  let reduced = prefersReduced;
  let replaying = false;
  let spent = 0;
  let reviewStarted = false;
  let endAgentDemo: (() => void) | undefined;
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
  // The subtitles stay at the bottom; the page scrolls instead, when the
  // action would happen under them. Returns how far it scrolled.
  function scroller(from: Element) {
    for (let element = from.parentElement; element; element = element.parentElement) {
      const { overflowY } = getComputedStyle(element);
      if ((overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight) return element;
    }
    return document.scrollingElement;
  }
  // Screens that can't scroll, like review with its buttons at the bottom:
  // the subtitle rises just above the action until the page changes.
  let raisedOn = "";
  async function raise(top: number) {
    subtitle.style.bottom = `${Math.max(14, window.innerHeight - top + 16)}px`;
    raisedOn = location.pathname + location.search;
    await wait(reduced ? 0 : 260);
  }
  function lower() {
    if (!subtitle.style.bottom || raisedOn === location.pathname + location.search) return;
    subtitle.style.bottom = "";
  }
  subtitle.style.bottom = "";
  let lastScroll = 0;
  async function scrollClear(from: Element, bottom: number, settle = true) {
    const limit = window.innerHeight - subtitleZone;
    if (bottom <= limit) return 0;
    // A smooth scroll is still running: don't stack another on it.
    if (performance.now() - lastScroll < 450) return 0;
    const box = scroller(from);
    if (!box) return 0;
    lastScroll = performance.now();
    const before = box.scrollTop;
    // A generous step, so typing down the page scrolls now and then, not every line.
    box.scrollBy({ top: bottom - limit + window.innerHeight * 0.3, behavior: reduced ? "instant" : "smooth" });
    if (settle) await wait(reduced ? 0 : 380);
    return box.scrollTop - before;
  }


  async function until<T>(read: () => T | undefined | false, missing: string, finishAction = false, timeout = 10_000): Promise<T> {
    const deadline = performance.now() + timeout;
    do {
      if (!finishAction) signal.throwIfAborted();
      const result = read();
      if (result) {
        signal.throwIfAborted();
        return result;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    } while (performance.now() < deadline);
    throw new Error(`Could not open ${missing}.`);
  }

  // Whether the subtitle's column (centered, see .tour-subtitle) is over this
  // box's columns. A target beside it, like the sidebar, never needs clearing.
  function underSubtitleColumn(rect: DOMRect) {
    const width = Math.min(760, window.innerWidth - 2 * (196 + 32));
    const left = (window.innerWidth - width) / 2;
    return rect.right > left - 12 && rect.left < left + width + 12;
  }
  // A hand reaching for a target: longer for farther ones, along a slight arc,
  // picking up speed and settling gently.
  async function move(
    target: HTMLElement | Point, beam = false, xFraction = 0.5,
    drag?: (point: Point) => void,
  ) {
    let rect = target instanceof HTMLElement ? target.getBoundingClientRect() : undefined;
    // A target taller than half the window (a whole page) is pointed at in
    // its middle: the subtitle may cover its lower part.
    if (rect && target instanceof HTMLElement && !drag && rect.height < window.innerHeight / 2 && underSubtitleColumn(rect)) {
      lower();
      await scrollClear(target, rect.bottom);
      rect = target.getBoundingClientRect();
      if (rect.bottom > window.innerHeight - subtitleZone) await raise(rect.top);
    }
    const end = rect ? { x: rect.left + rect.width * xFraction, y: rect.top + rect.height / 2 } : { ...target as Point };
    // The middle of a page can be off screen or under the subtitle.
    if (rect && rect.height >= window.innerHeight / 2) end.y = Math.max(Math.min(end.y, window.innerHeight - subtitleZone - 24, rect.bottom - 8), rect.top + 8);
    if (!rect && !drag) {
      // Points come from the note, so scroll the note and follow the point.
      const note = editor()?.editor.view.dom;
      if (note) end.y -= await scrollClear(note, end.y + 12);
    }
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
  async function click(act: () => unknown, settle = true) {
    await wait(280);
    cursor.dataset.pressed = "";
    try { await wait(130); }
    finally { delete cursor.dataset.pressed; }
    signal.throwIfAborted();
    await act();
    if (settle) await wait(380);
  }
  // WebKit can keep drawing the caret at its old place after a programmatic
  // insert. Reapplying the unchanged selection makes it repaint (see Tiptap.tsx).
  // The position comes from the editor, never from the DOM: right after a new
  // line the DOM selection can lag, and reapplying it would move the editor's.
  function redrawCaret() {
    const current = editor();
    const view = current?.editor.view;
    if (!view || document.activeElement !== view.dom || !view.state.selection.empty) return;
    const selection = document.getSelection();
    if (!selection) return;
    const { node, offset } = view.domAtPos(view.state.selection.head);
    const range = document.createRange();
    range.setStart(node, offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  // Types through the editor's input handling, so Markdown shortcuts like "## " apply.
  function textInput(text: string) {
    const note = activeNote();
    focusNow(note);
    const { view } = note;
    const { from, to } = view.state.selection;
    const insertText = () => view.state.tr.insertText(text, from, to).scrollIntoView();
    if (!view.someProp("handleTextInput", handle => handle(view, from, to, text, insertText))) view.dispatch(insertText());
  }
  // Keycaps beside the cursor teach the shortcut the tour is pressing.
  const keycast = cursor.parentElement!.querySelector<HTMLElement>(".tour-keys") ?? (() => {
    const element = document.createElement("div");
    element.className = "tour-keys";
    element.setAttribute("aria-hidden", "true");
    cursor.parentElement!.append(element);
    return element;
  })();
  let keycastTimer = 0;
  async function press(combo: string, act: () => void) {
    keycast.replaceChildren(...combo.split("-").map(part => {
      const cap = document.createElement("kbd");
      cap.textContent = part.length === 1 ? part.toUpperCase() : formatKeys(part);
      return cap;
    }));
    keycast.style.transform = `translate(${Math.min(point.x + 18, window.innerWidth - 160)}px, ${point.y + 24}px)`;
    window.clearTimeout(keycastTimer);
    keycast.dataset.on = "";
    await wait(450);
    act();
    keycastTimer = window.setTimeout(() => delete keycast.dataset.on, reduced ? 0 : 1300);
    await wait(700);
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
      redrawCaret();
      const caretBox = document.getSelection()?.rangeCount ? document.getSelection()!.getRangeAt(0).getBoundingClientRect() : undefined;
      if (caretBox?.height && document.activeElement) await scrollClear(document.activeElement, caretBox.bottom, false);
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
  async function activate(target: HTMLElement, act: () => void | Promise<void> = () => target.click()) {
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
  async function openSettings() {
    if (location.pathname !== "/settings") {
      const link = await until(() => visible('a[aria-label="Settings"]'), "Settings");
      await activate(link, () => navigate("settings"));
    }
    await until(() => visible('[id^="settings-nav-"]'), "Settings");
  }
  async function settings(section: string) {
    await openSettings();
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
  // Change page the way a person would, so every page change is a visible
  // click: the header's section menu, else the module in the sidebar. A direct
  // route change is only the fallback when neither is on screen.
  async function goTo(page: "note" | "review" | "files") {
    const id = moduleId();
    const onPage = () => page === "note"
      ? location.pathname === `/${id}`
      : location.pathname === `/${page}` && decodeURIComponent(location.search).includes(id) &&
        // A review started from the note is not the module's review home.
        !(page === "review" && location.search.includes("today"));
    if (onPage()) return;
    const label = { note: "Notes", review: "Review", files: "Files" }[page];
    let menu = visible<HTMLButtonElement>('button[aria-label="Select module section"]');
    if (!menu && page !== "note") {
      await goTo("note");
      menu = visible<HTMLButtonElement>('button[aria-label="Select module section"]');
    }
    if (menu) {
      await activate(menu);
      const item = await until(() => visible<HTMLElement>('[role="menuitemradio"]', label), label).catch(error => {
        if (signal.aborted) throw error;
      });
      if (item) await activate(item);
    } else {
      const row = [...document.querySelectorAll<HTMLAnchorElement>("a[href]")]
        .find(link => !link.closest(".tour-overlay") && link.getClientRects().length && new URL(link.href).pathname === `/${id}`);
      if (row) await activate(row);
    }
    if (!onPage()) await navigate(page, id);
  }
  async function openNote() {
    await goTo("note");
    await until(() => {
      const current = editor();
      return current?.id === session.module && current?.editor.view.dom.getClientRects().length;
    }, "the tour note");
    await wait(350);
  }
  // Tiptap's focus command focuses on the next frame. Typing before then lets
  // WebKit put its caret at the line start on focus, and the editor adopts it,
  // so later letters land before earlier ones. Focus synchronously instead:
  // ProseMirror then writes its own selection to the DOM.
  function focusNow(note: Editor) {
    if (!note.view.hasFocus()) note.view.focus();
  }
  function insert(text: string) {
    const note = activeNote();
    focusNow(note);
    note.chain().insertContent(text).scrollIntoView().run();
  }
  async function caret() {
    const note = activeNote();
    const before = note.view.coordsAtPos(note.state.selection.to);
    await scrollClear(note.view.dom, before.bottom);
    const at = note.view.coordsAtPos(note.state.selection.to);
    await move({ x: at.left, y: (at.top + at.bottom) / 2 }, true);
  }
  // Puts the caret on an empty line at the end of the note.
  async function newLine(section?: string) {
    const note = activeNote();
    const end = section ? outline(note.state.doc).find(heading => heading.title === section)?.end : note.state.doc.content.size;
    if (end === undefined) throw new Error(`Could not find the ${section} section.`);
    const last = note.state.doc.resolve(end).nodeBefore;
    const at = last?.type.name === "paragraph" && !last.content.size ? end - 1 : end + 1;
    if (at > end) note.commands.insertContentAt(end, { type: "paragraph" });
    note.chain().focus().setTextSelection(at).scrollIntoView().run();
    await caret();
  }
  // Pastes rich text through the editor's own paste handling, like Cmd+V.
  async function paste(html: string) {
    await wait(300);
    const note = activeNote();
    note.commands.focus();
    await press("Mod-v", () => { if (!note.view.pasteHTML(html)) note.commands.insertContent(html); });
    note.commands.scrollIntoView();
    await caret();
    await wait(1400);
  }
  async function heading(title: string, level: 1 | 2 | 3 = 2) {
    // Typed the Markdown way, which teaches the shortcut.
    await type(`${"#".repeat(level)} `, textInput);
    if (!activeNote().isActive("heading", { level })) activeNote().commands.setHeading({ level });
    await type(title, insert);
    activeNote().commands.enter();
    await caret();
  }
  const gradeButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>(`${tourReview} button`)]
    .find(button => !button.disabled && button.textContent?.startsWith(label) && button.getClientRects().length);
  const showButton = () => gradeButton("Show answer") ?? gradeButton("Show next item");
  const reviewFinished = () => !!visible(`${tourReview} h1`, "Study session finished") ||
    [...document.querySelectorAll(`${tourReview} p`)].some(p => p.textContent?.startsWith("You reviewed"));

  function pastePicture(note: Editor, file: File) {
    const data = new DataTransfer();
    data.items.add(file);
    const paste = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    if (!note.view.someProp("handlePaste", handle => handle(note.view, paste, note.state.selection.content()))) {
      throw new Error("Could not paste the tour picture.");
    }
  }

  async function openFile(name: string, makeBytes: () => Uint8Array | Promise<Uint8Array>) {
    const module = moduleId();
    await goTo("files");
    const files = await listDocuments({ moduleId: module });
    let file = files.find(file => file.name === name);
    if (!file) {
      const bytes = await makeBytes();
      signal.throwIfAborted();
      // Await the write so a jump or exit cannot delete its module mid-import.
      file = await addDocumentBytes({ moduleId: module, name, bytes: Array.from(bytes) });
      await queryClient.invalidateQueries({ queryKey: documentsKey });
      signal.throwIfAborted();
    }
    const row = await until(() => visible(`[data-files-view] button [title="${name}"]`)?.closest("button") ?? undefined, name);
    await activate(row);
    return file;
  }

  async function selectPdfText(text: HTMLElement) {
    const rect = text.getBoundingClientRect();
    const y = rect.top + rect.height / 2;
    const start = { x: rect.left + 0.25, y };
    const end = { x: rect.right - 0.25, y };
    await dragPointer(text, start, end, true);
  }

  async function dragPointer(target: HTMLElement, start: Point, end: Point, beam = false) {
    const pointer = (type: string, at: Point, buttons: number) => target.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerType: "mouse", pointerId: 1, isPrimary: true,
      clientX: at.x, clientY: at.y, buttons, button: type === "pointermove" ? -1 : 0,
    }));
    // A crop uses the PDF’s client coordinates, independent of note scrolling.
    if (beam) await move(start, true);
    else await move(start, false, 0.5, () => {});
    await wait(250);
    pointer("pointerdown", start, 1);
    if (!beam) cursor.dataset.pressed = "";
    try {
      await move(end, beam, 0.5, at => pointer("pointermove", at, 1));
      pointer("pointerup", end, 0);
    } finally {
      delete cursor.dataset.pressed;
      if (signal.aborted) pointer("pointercancel", end, 0);
    }
  }

  async function cropPastPaperQuestion(reader: string) {
    const cropTool = await until(() => visible<HTMLButtonElement>(`${reader} button[aria-label="Crop question"]:not(:disabled)`)
      ?? visible<HTMLButtonElement>(`${reader} button[aria-label="Crop question"][aria-pressed="true"]`), "Crop question");
    if (cropTool.getAttribute("aria-pressed") !== "true") await activate(cropTool);
    await until(() => visible(`${reader} [role="status"] span`, "Drag around the question or part"), "the crop instructions");
    const page = `${reader} [data-pdf-page="1"]`;
    const selection = await until(() => visible(`${page} [aria-label="Drag a region on this PDF page"]`), "the PDF crop area");
    const question = await until(() => visible(`${page} .textLayer span`, pastPaperQuestion), "the first past paper question");
    question.scrollIntoView({ block: "center", inline: "center" });
    const rect = question.getBoundingClientRect();
    const padding = rect.height * 0.7;
    await dragPointer(selection, { x: rect.left - padding, y: rect.top - padding },
      { x: rect.right + padding, y: rect.bottom + padding });
  }

  function closeTourDialog(title: string) {
    visible(`${nameDialog}[data-open] [data-slot="dialog-title"]`, title)
      ?.closest(nameDialog)?.querySelector<HTMLButtonElement>('button[data-slot="dialog-close"]')?.click();
  }

  async function openStudyMore() {
    const launch = buttonNamed("Study more");
    if (launch) await activate(launch);
    else {
      // The desktop scope menu also offers Study more during the daily queue.
      const scope = buttonNamed("Select review module");
      if (scope) {
        await activate(scope);
        const item = visible('[role="menuitem"]', "Study more");
        if (item) await activate(item);
        else await click(() => { scope.click(); requestStudyMore(moduleId()); });
      } else requestStudyMore(moduleId());
    }
    return until(() => visible(`${nameDialog} h2`, "Study more"), "the Study more choices");
  }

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
      const note = activeNote();
      const firstLine = await until(() => note.view.dom.querySelector<HTMLElement>("h1, p") ?? undefined, "the note editor");
      firstLine.scrollIntoView({ block: "center" });
      await move(firstLine, true, 0.01);
      // Later steps insert content under these headings, so revisiting this
      // step must keep their existing positions and the note beneath them.
      if (session.done.has("headings")) return;
      await click(() => activeNote().commands.focus("start"));
      await heading(lectureTitle, 1);
      await heading("Cell structure");
      await type(noteLine, insert);
      activeNote().commands.enter();
      await paste(structurePaste);
      await newLine();
      await heading(organelles);
      await type("The nucleus holds the DNA and controls what the cell does.", insert);
      activeNote().commands.enter();
      await paste(organellesPaste);
    },
    contents: async () => {
      // Hovering the rail of dashes beside the note opens its contents; a row jumps there.
      const hover = (element: HTMLElement) => {
        const box = element.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, pointerType: "mouse", bubbles: true };
        element.dispatchEvent(new PointerEvent("pointerover", at));
        element.dispatchEvent(new PointerEvent("pointermove", at));
      };
      const nav = await until(() => visible<HTMLElement>('nav[aria-label="Table of contents"]'), "the table of contents");
      const dash = await until(() => [...nav.querySelectorAll<HTMLButtonElement>(".toc-dash")].find(item => item.getClientRects().length), "the contents rail");
      await move(dash);
      hover(dash);
      const row = await until(() => [...document.querySelectorAll<HTMLButtonElement>(".toc-popup .toc-item")]
        .find(item => item.textContent?.includes(organelles) && item.getClientRects().length), "the contents panel");
      await wait(1100);
      await move(row);
      hover(row);
      await click(() => row.click());
      await wait(900);
      nav.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: document.body }));
    },
    focus: async () => {
      const note = activeNote();
      const target = await until(() => [...note.view.dom.querySelectorAll<HTMLElement>("h1, h2, h3")]
        .find(heading => heading.textContent?.trim() === organelles), organelles);
      target.scrollIntoView({ block: "center" });
      await move(target, false, 0.15);
      // The heading's actions follow the caret's heading on every editor change
      // while the note is focused, so put the caret in the hovered heading too.
      const section = outline(note.state.doc).find(heading => heading.title === organelles);
      if (section) note.chain().setTextSelection(section.pos + 1).run();
      target.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
      const toggle = (label: string) => until(() => visible(`[data-heading-action] button[aria-label="${label}"]`), label);
      await activate(await toggle("Focus on this section"));
      await until(() => typeof sectionFocusKey.getState(note.state) === "number", "the focused section");
      await wait(1000);
      await activate(await toggle("Show the whole note"));
      await until(() => sectionFocusKey.getState(note.state) === null, "the full note");
    },
    format: async () => {
      const note = activeNote();
      let from = 0;
      note.state.doc.descendants((node, pos) => {
        if (node.isText && node.text?.includes("cell membrane")) from = pos + node.text.indexOf("cell membrane");
      });
      if (!from) throw new Error("Could not find the text to format.");
      const to = from + "cell membrane".length;
      note.chain().focus().setTextSelection(from).scrollIntoView().run();
      await caret();
      const end = note.view.coordsAtPos(to);
      await move({ x: end.left, y: (end.top + end.bottom) / 2 }, true);
      note.commands.setTextSelection({ from, to });
      await until(() => visible('[aria-label="Text formatting"]'), "the formatting menu");
      await wait(500);
      for (const [combo, mark] of [["Mod-b", "bold"], ["Mod-Shift-h", "highlight"]] as const) {
        if (!note.isActive(mark)) await press(combo, () => mark === "bold" ? note.commands.toggleBold() : note.commands.toggleHighlight());
        await until(() => note.isActive(mark), `the ${mark} formatting`);
        await wait(700);
      }
      note.commands.focus("end");
    },
    insert: async () => {
      await newLine();
      await type("/tab", insert);
      const table = await until(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(option => option.textContent?.startsWith("Table") && option.getClientRects().length), "the insert menu");
      await wait(900);
      await activate(table);
      await until(() => activeNote().isActive("table"), "the table");
      const rows = [
        ["Part", "Job", "Found in"],
        ["Nucleus", "Holds the DNA", "Plant and animal cells"],
        ["Ribosome", "Builds proteins", "All cells"],
        ["Cell wall", "Keeps the cell's shape", "Plants, fungi and bacteria"],
      ];
      for (const [index, cell] of rows.flat().entries()) {
        if (index && !activeNote().commands.goToNextCell()) {
          activeNote().chain().addRowAfter().goToNextCell().run();
        }
        await type(cell, insert);
      }
    },
    code: async () => {
      await newLine("Cell structure");
      await type("/code", insert);
      const option = await until(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(item => item.textContent?.startsWith("Code block") && item.getClientRects().length), "the Code block option");
      await activate(option);
      await until(() => activeNote().isActive("codeBlock"), "the code block");
      await type("cells_per_mm = cells / width_mm", insert);
    },
    image: async () => {
      const file = await diagram();
      await newLine(organelles);
      const note = activeNote();
      const count = note.view.dom.querySelectorAll('img[alt="Cell diagram.png"]').length;
      await press("Mod-v", () => pastePicture(note, file));
      await until(() => [...note.view.dom.querySelectorAll<HTMLImageElement>('img[alt="Cell diagram.png"]')]
        .filter(image => image.naturalWidth).length > count, "the pasted diagram", true);
    },
    card: async () => {
      await newLine(organelles);
      await type(cardLine, insert);
    },
    cloze: async () => {
      await newLine();
      await heading("Photosynthesis");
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
      await heading("Cell division");
      if (!activeNote().commands.insertGroupCard("list")) throw new Error("Could not make the list card.");
      await type("Stages of cell division", insert);
      activeNote().commands.enterGroupAnswer();
      await caret();
      for (const [index, item] of ["Prophase", "Metaphase", "Anaphase", "Telophase"].entries()) {
        if (index) activeNote().commands.splitListItem("listItem");
        await type(item, insert);
      }
    },
    latex: async () => {
      await newLine();
      await heading("Microscopy");
      const formula = "M = M_o M_e = 400";
      await type("Total magnification: ", insert);
      // Shortcut first: it opens an empty equation, then the formula goes in.
      await press(action("math.inline").keys, () => {
        if (!activeNote().commands.toggleInlineMath()) throw new Error("Could not start the inline equation.");
      });
      await type(formula, insert);
      await wait(600);
      // Step out of the equation so it renders.
      const note = activeNote();
      note.commands.setTextSelection(note.state.selection.$head.after());
      await caret();
    },
    occlusion: async () => {
      // Masks go on the diagram pasted in the Images step.
      const note = activeNote();
      const picture = await until(() => [...note.view.dom.querySelectorAll<HTMLImageElement>('img[alt="Cell diagram.png"]')]
        .find(image => image.naturalWidth), "the cell diagram");
      picture.scrollIntoView({ block: "center", behavior: reduced ? "instant" : "smooth" });
      await wait(reduced ? 0 : 450);
      // Its actions appear once the image is selected, as after a click.
      const holder = picture.closest<HTMLElement>(".note-image-block") ?? picture;
      let imageAt = -1;
      note.state.doc.descendants((node, pos) => {
        if (imageAt < 0 && node.isAtom && note.view.nodeDOM(pos)?.contains(picture)) imageAt = pos;
      });
      if (imageAt < 0) throw new Error("Could not find the cell diagram in the note.");
      await move(holder);
      await click(() => activeNote().commands.setNodeSelection(imageAt));
      const actions = await until(() => visible<HTMLButtonElement>('button[aria-label="Image actions"]'), "the image actions");
      await activate(actions);
      await activate(await until(() => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
        .find(item => item.textContent?.trim().startsWith("Occlusion") && item.getClientRects().length), "Occlusion"));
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
      await openNote();
      // The note's Review button starts this module's cards straight away.
      const reviewLink = () => [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/review?"][href*="today=true"]')]
        .find(link => link.textContent?.startsWith("Review") && link.getClientRects().length);
      // Due counts refresh shortly after the cards are saved.
      for (let tries = 0; tries < 75 && !reviewLink(); tries++) {
        signal.throwIfAborted();
        await new Promise(resolve => setTimeout(resolve, 40));
      }
      const start = reviewLink();
      if (start) await activate(start);
      else {
        // Nothing counted as due yet: Review > Biology starts it the same way.
        await activate(await sidebar("Review"));
        await until(() => location.pathname === "/review", "Review");
        await activate(await until(() => [...document.querySelectorAll<HTMLButtonElement>("main li button:not(:disabled)")]
          .find(button => button.querySelector("span")?.textContent?.trim() === "Biology" && button.getClientRects().length), "Biology in Review"));
      }
      const answer = await until(() => showButton() ?? gradeButton("Good"), "Show answer");
      await move(answer);
      await wait(900);
      if (answer === showButton()) await press("Space", () => answer.click());
      reviewStarted = true;
    },
    grade: async () => {
      if (!reviewStarted || !visible(tourReview) || reviewFinished()) await actions.review();
      for (let turn = 0; turn < 20; turn++) {
        const next = await until(() =>
          reviewFinished() || showButton() || gradeButton("Good"), "the next card");
        if (next === true) return;
        await activate(next);
        await wait(550);
      }
      throw new Error("The review did not finish.");
    },
    studyMore: async () => {
      await goTo("review");
      await until(() => !visible(tourReview), "the review home");
      await openStudyMore();
      const random = await until(() => visible('button[aria-label^="Everything in random order,"]:not(:disabled)'), "random practice");
      await wait(1000);
      await activate(random);
      await activate(await until(showButton, "the custom study card"));
    },
    practiceSection: async () => {
      await goTo("review");
      const part = 'section[aria-labelledby="review-one-part"]';
      const row = () => [...document.querySelectorAll<HTMLButtonElement>(`${part} button:not(:disabled)`)]
        .find(button => !button.getAttribute("aria-label")?.startsWith("Show sections") && button.textContent?.includes(organelles) && button.getClientRects().length);
      // Organelles sits inside the lecture's heading, which starts folded.
      const unfold = await until(() => row() ?? visible<HTMLButtonElement>(`${part} button[aria-label="Show sections in ${lectureTitle}"]`), organelles);
      if (unfold !== row()) await activate(unfold);
      const section = await until(row, organelles);
      await activate(section);
      await activate(await until(showButton, "the section's first card"));
    },
    statistics: async () => {
      await goTo("review");
      await activate(await button("Statistics"));
      await until(() => location.pathname === "/statistics", "Statistics");
      const chart = await until(() => visible("main h2"), "the charts");
      await move(chart);
    },
    files: async () => {
      await openFile(pdfName, handout);
      const line = await until(() => visible(".pdf-viewer .textLayer span", pdfQuote), "the PDF text");
      await move(line, true, 0.15);
    },
    quotePdf: async () => {
      if (!visible(".pdf-viewer .textLayer span", pdfQuote)) await openFile(pdfName, handout);
      const line = await until(() => visible(".pdf-viewer .textLayer span", pdfQuote), "the PDF text");
      line.scrollIntoView({ block: "center", inline: "center" });
      const draft = pdfQuoteStore(moduleId());
      try {
        await selectPdfText(line);
        await activate(await button("Quote text"));
        await activate(await button("Open note"));
        await until(() => editor()?.id === moduleId() && editor()?.editor.view.dom.getClientRects().length, "the destination note");
        await newLine("Cell structure");
        const insert = await until(() => visible('[data-pdf-quote-controls] button:not(:disabled)', "Insert at cursor"), "Insert at cursor");
        await activate(insert);
        await until(() => !draft.state && activeNote().state.doc.textContent.includes(pdfQuote), "the linked quote");
      } finally {
        draft.setState(current => current?.status === "draft" ? null : current);
      }
    },
    documents: async () => {
      await openFile(wordName, labNotes);
      const sheet = await until(() => visible('.word-editor [data-testid="folio-editor"]'), "the Word document");
      await move(sheet);
    },
    slides: async () => {
      await openFile(presentationName, cellSlides);
      const position = ".presentation-editor .presentation-navigation span";
      const previous = '.presentation-editor button[aria-label="Previous slide"]:not(:disabled)';
      await until(() => visible(position), "the presentation navigation");
      for (let page = 0; page < 2 && !visible(position, "1 of 3"); page++) {
        await activate(await until(() => visible(previous), "Previous slide"));
      }
      for (let page = 2; page <= 3; page++) {
        await wait(1000);
        await activate(await until(() => visible('.presentation-editor button[aria-label="Next slide"]:not(:disabled)'), "Next slide"));
        await until(() => visible(position, `${page} of 3`), `slide ${page}`);
      }
    },
    questions: async () => {
      const module = moduleId();
      if (!bankEnabled()) {
        // The sidebar hides its Questions link when the bank is unavailable.
        await navigate("questions");
        await until(() => visible("p", "Questions are not available."), "the Questions page");
        return;
      }
      const file = await openFile(pastPaperName, pastPaper);
      const key = bankKey(module);
      const fromPaper = (bank: Bank | null | undefined) =>
        Object.entries(bank?.questions ?? {}).find(([, question]) =>
          !question.deleted && questionSource(bank?.revisions[question.revisionId]) === file.id)?.[0];
      let questionId = fromPaper(await queryClient.fetchQuery(bankQuery(module, true)));
      if (!questionId) {
        const reader = "[data-files-view] .pdf-viewer";
        const cropDialog = `${reader} .question-crop-bar`;
        if (!visible(cropDialog)) await cropPastPaperQuestion(reader);
        const save = await until(() => visible(`${cropDialog} button[aria-label="Question 1"]:not(:disabled)`), "save Question 1", true);
        await activate(save);
        // A jump must wait for an admitted save before checking for duplicates.
        questionId = await until(() => fromPaper(queryClient.getQueryData<Bank>(key)), "the saved question", true);
      }
      await activate(await sidebar("Questions"));
      const link = await until(() => [...document.querySelectorAll<HTMLAnchorElement>(".questions-module h2 a")]
        .find(link => new URL(link.href).searchParams.get("module") === module), "the module’s Questions link");
      await activate(link);
      const image = await until(() => {
        const crop = visible<HTMLImageElement>(`[data-question-id="${CSS.escape(questionId)}"] img`);
        return crop?.naturalWidth ? crop : undefined;
      }, "the saved crop");
      image.scrollIntoView({ block: "center" });
      await move(image);
    },
    lectures: async () => {
      await openNote();
      const record = visible('button[aria-label="Record lecture"]');
      if (record) {
        await move(record);
        return;
      }
      // Off by default: its switch is in Labs.
      await openSettings();
      if (visible("#settings-nav-labs")) {
        await settings("labs");
        await show('#settings-section-labs section[aria-label="Lecture recording"]', "the lecture recording switch");
        return;
      }
      await settings("editor");
      for (let tries = 0; tries < 40 && !visible(`#${settingsCopy.lecture.id}`); tries++) await new Promise(resolve => setTimeout(resolve, 40));
      if (visible(`#${settingsCopy.lecture.id}`)) await show(`#${settingsCopy.lecture.id}`, "the lecture recording setting");
      else await show("#settings-section-editor", "the editor settings");
    },
    todo: async () => {
      await openNote();
      const note = activeNote();
      note.commands.focus("end");
      await caret();
      const place = captureTodoPlace(note.view.dom);
      if (place.moduleId !== moduleId() || !place.source) throw new Error("Could not link the todo to the tour note.");
      await press(action("todo.add").keys, () => openTodoCapture(place));
      const input = await until(() => visible<HTMLInputElement>('input[aria-label="Add a todo"]'), "Add to Todo");
      await move(input, true, 0.12);
      const title = "Sketch a cell from memory";
      await typeIn(input, title);
      await press("Enter", () => sendTourKey(input, "Enter"));
      await until(() => !input.closest('[data-slot="dialog-content"][data-open]'), "the closed todo capture");
      await activate(await sidebar("Todo"));
      const todo = await until(() => visible(`[data-todo-row][aria-label="${title}"]`), "the captured todo");
      await move(todo);
    },
    search: async () => {
      await openNote();
      const key = action("palette.open").keys.split("-").pop()!;
      const open = new KeyboardEvent("keydown", { key, metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true });
      tourKeys.add(open);
      await press(action("palette.open").keys, () => document.body.dispatchEvent(open));
      const input = await until(() => visible<HTMLInputElement>('input[aria-label="Search modules and commands"]'), "search");
      await move(input, true, 0.1);
      await typeIn(input, "cell");
    },
    shortcuts: async () => {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const help = await button("Help");
      await move(help);
      const question = new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true, cancelable: true });
      tourKeys.add(question);
      await press("?", () => document.body.dispatchEvent(question));
      await wait(300);
      if (!visible(`${nameDialog} [data-slot="dialog-title"]`, "Keyboard shortcuts")) {
        await activate(help);
        await activate(await until(() => visible('[role="menuitem"][aria-keyshortcuts="?"]'), "Keyboard shortcuts"));
      }
      const list = await until(() => visible(`${nameDialog} [data-slot="dialog-title"]`, "Keyboard shortcuts"), "the shortcut list");
      await move(list);
      await wait(1500);
      await activate(await until(() => visible(`${nameDialog}[data-open] button[data-slot="dialog-close"]`), "Close shortcuts"));
    },
    agent: async () => {
      // Chat is an opt-in feature in Labs.
      await openSettings();
      if (visible("#settings-nav-labs")) {
        await settings("labs");
        await show('#settings-section-labs section[aria-label="Agent chat"]', "the Agent chat switch");
      } else await settings("agents");
      await wait(1200);
      await openNote();
      // Restored by the next step, and by cleanup after a reload.
      if (!agentSettings.state.enabled) setAgentSettings({ enabled: true });
      const prompt = "Quiz me on the organelles in this lecture";
      const panelSelector = 'aside[aria-label="Agent chat"]';
      const visiblePanel = () => visible(panelSelector);
      if (!visiblePanel()) {
        const control = await until(() => visible('[data-side-tabs] [role="tab"]', "Chat") ??
          buttonNamed("Show chat") ?? buttonNamed("Show side panel"), "the chat button");
        await activate(control);
        const tab = visible('[data-side-tabs] [role="tab"]', "Chat");
        if (!visiblePanel() && tab) await activate(tab);
      }
      const panel = await until(visiblePanel, "the agent chat");
      await restore();
      signal.throwIfAborted();
      const demo = beginTourChat(moduleId(), prompt);
      if (!demo) {
        await move(panel);
        return;
      }
      endAgentDemo = demo.close;
      const agent = shownAgent();
      const account = checkSetup(agent).then(probe => probe?.state === "ready" && !signal.aborted ? checkAccount(agent) : undefined);
      const composerSelector = `${panelSelector} [role="textbox"][aria-label="Message"]`;
      // The composer is a small Tiptap editor: type through its view, like the
      // note, and look it up again in case the panel re-rendered it.
      const composerView = () => (visible(composerSelector) as (HTMLElement & { editor?: Editor }) | undefined)?.editor?.view;
      const composer = await until(() => composerView() && visible(composerSelector), "the chat composer");
      await move(composer, true);
      await click(() => composerView()?.focus());
      await type(prompt, part => {
        const view = composerView();
        if (!view) throw new Error("Could not type into the chat composer.");
        if (!view.hasFocus()) view.focus();
        if (!view.someProp("handleTextInput", f => f(view, view.state.selection.from, view.state.selection.to, part, () => view.state.tr.insertText(part)))) {
          view.dispatch(view.state.tr.insertText(part));
        }
      });
      const connected = await account;
      signal.throwIfAborted();
      if (connected !== "signed-in") {
        await wait(1200);
        await settings(document.querySelector("#settings-nav-labs") ? "labs" : "agents");
        await show(`#${settingsCopy.agentAccount.id}`, "the agent account control");
        return;
      }
      const send = await until(() => visible(`${panelSelector} button[aria-label="Send"]:not(:disabled)`), "Send");
      await activate(send, () => {
        if (location.pathname === `/${moduleId()}` && visible(composerSelector)?.textContent === prompt &&
          shownAgent() === agent && chat.state.status === "idle") demo.submit(() => send.click());
      });
      const reply = await until(() => visible(`${panelSelector} .agent-reply`) ?? (chat.state.status === "idle"),
        "the agent’s reply", false, 25_000).catch(error => {
        signal.throwIfAborted();
        if (!(error instanceof Error)) throw error;
        return undefined;
      });
      if (reply instanceof HTMLElement) await move(reply);
      else await move(panel);
    },
    device: async () => {
      await openNote();
      await move(await sidebar("Biology"));
    },
    sync: async () => {
      await settings("sync-backups");
      const heading = await show(`#${settingsCopy.sync.id}`, "the sync settings");
      const email = visible<HTMLInputElement>("#sync-email");
      if (email) {
        await move(email, true, 0.13);
        await click(() => email.focus());
        const previous = email.value;
        try {
          await typeIn(email, "student@example.com");
          await wait(1000);
        } finally {
          const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
          setValue.call(email, previous);
          email.dispatchEvent(new Event("input", { bubbles: true }));
        }
      } else {
        const status = heading.closest("section")?.querySelector("p");
        if (status) await move(status);
      }
    },
    backups: async () => {
      await settings("sync-backups");
      await show(`#${settingsCopy.backups.id}`, "the backups");
      const list = await until(() => {
        const section = visible(`#${settingsCopy.backups.id}`)?.closest("section");
        return section?.querySelector<HTMLButtonElement>('button[aria-label^="Restore backup from "]')
          ?? [...section?.querySelectorAll("p") ?? []].find(row => row.textContent?.includes("No backups yet."));
      }, "the list of backups");
      if (list instanceof HTMLButtonElement) {
        await activate(list);
        await until(() => visible(`${nameDialog} [data-slot="dialog-title"]`, "Restore backup?"), "the backup details");
        await wait(1000);
        await activate(await until(() => visible(`${nameDialog}[data-open] button`, "Cancel"), "Cancel restore"));
      } else await move(list);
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
    closeTourDialog("Study more");
    closeTourDialog("Keyboard shortcuts");
    closeTourDialog("Restore backup?");
    const focused = editor();
    if (focused && typeof sectionFocusKey.getState(focused.editor.state) === "number") focused.editor.commands.showDocument();
    endAgentDemo?.();
    endAgentDemo = undefined;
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
  const replayed = replayFor(startAt);
  // Going back to a step: put the note back as it was before the earliest step
  // shown from there on, and forget those steps, so nothing is added twice.
  const redone = steps.slice(startAt).find(step => session.done.has(step.id) && session.snapshots.has(step.id));
  if (redone) {
    reduced = true;
    await openNote();
    activeNote().commands.setContent(session.snapshots.get(redone.id)!);
    reduced = prefersReduced;
  }
  if (steps.slice(startAt).some(step => session.done.has(step.id))) {
    for (const step of steps.slice(startAt)) session.done.delete(step.id);
  }
  try {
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
      const before = editor();
      if (before && before.id === session.module) session.snapshots.set(id, before.editor.getJSON());
      await actions[id]();
      session.done.add(id);
      // Leave time to read the line, or to hear it once it has a recording.
      await wait(Math.max(1600, 1400 + line.split(" ").length * 340 - spent));
    }
  } finally {
    if (endAgentDemo) {
      endAgentDemo();
      restoreTourAgent();
    }
  }
}
