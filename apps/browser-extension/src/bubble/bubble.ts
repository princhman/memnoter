// On every web page, when switched on in the popup: a small bubble by a
// selection, with Reference and Highlight. It lives in a closed shadow root, so the page can't style or
// press it.
import type { CopyStatus } from "../types.ts";

const STYLE = `
:host { all: initial; }
.box {
  position: fixed; z-index: 2147483647; display: flex; align-items: center; gap: 2px;
  max-width: min(440px, calc(100vw - 16px)); padding: 4px; border-radius: 10px;
  background: #fff; color: #111; box-shadow: 0 4px 18px rgb(0 0 0 / 18%), 0 1px 3px rgb(0 0 0 / 12%);
  font: 500 13px/1.4 "Inter Variable", Inter, system-ui, sans-serif; white-space: nowrap;
}
button {
  font: inherit; color: inherit; height: 28px; padding: 0 10px; border: 0; border-radius: 7px;
  background: transparent; cursor: pointer; flex: none;
}
button:hover, button:focus-visible { background: #f0f0f2; }
button:focus-visible { outline: 2px solid #777; outline-offset: -2px; }
button.link { color: #4329c9; }
.text { display: flex; flex-direction: column; min-width: 0; padding: 2px 8px; }
.text span { overflow: hidden; text-overflow: ellipsis; }
.text small { font: 400 12px/1.4 inherit; color: #6b6b70; white-space: normal; }
@media (prefers-color-scheme: dark) {
  .box { background: #222224; color: #e4e4e6; }
  button:hover, button:focus-visible { background: #343437; }
  button.link { color: #b3a6ff; }
  .text small { color: #a5a5aa; }
}`;

let host: HTMLElement | undefined;
let box: HTMLElement;
let selected: Range | undefined;
/** The bubble reports on a save until it times out or another selection starts. */
let reporting = false;
let timer = 0;
const marks: Range[] = [];
/** The range each Undo takes the mark from. */
let marked: Range | undefined;

function hide() {
  host?.remove();
  reporting = false;
  clearTimeout(timer);
}

function hideIn(delay: number) {
  clearTimeout(timer);
  timer = window.setTimeout(hide, delay);
}

function button(label: string, run: () => void, className = "") {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = label;
  element.className = className;
  // Pressing must not lose the selection, and only a person may press.
  element.addEventListener("mousedown", (event) => event.preventDefault());
  element.addEventListener("click", (event) => {
    if (event.isTrusted) run();
  });
  return element;
}

function message(text: string, detail = "") {
  const element = document.createElement("div");
  element.className = "text";
  element.setAttribute("role", "status");
  element.append(Object.assign(document.createElement("span"), { textContent: text }));
  element.append(Object.assign(document.createElement("small"), { textContent: detail }));
  element.lastElementChild!.toggleAttribute("hidden", !detail);
  return element;
}

/** Below the end of the selection, kept inside the window. */
function place(range: Range) {
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1] ?? range.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = box;
  const top = rect.bottom + 8 + height > innerHeight ? rect.top - height - 8 : rect.bottom + 8;
  box.style.left = `${Math.max(8, Math.min(rect.right - width / 2, innerWidth - width - 8))}px`;
  box.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
}

function show(...content: HTMLElement[]) {
  if (!host) {
    host = document.createElement("memnoter-bubble");
    const root = host.attachShadow({ mode: "closed" });
    root.append(Object.assign(document.createElement("style"), { textContent: STYLE }));
    box = root.appendChild(document.createElement("div"));
    box.className = "box";
  }
  if (!host.isConnected) document.documentElement.append(host);
  box.replaceChildren(...content);
  if (selected) place(selected);
}

/** A style of the page's own: Chromium skips ::highlight in injected sheets. */
let style: HTMLStyleElement | undefined;

function mark(range: Range) {
  if (!style?.isConnected) {
    style = document.createElement("style");
    style.dataset.memnoter = "";
    style.textContent = "::highlight(memnoter) { background-color: rgb(92 72 230 / 22%); }";
    document.documentElement.append(style);
  }
  marks.push(range);
  marked = range;
  CSS.highlights?.set("memnoter", new Highlight(...marks));
}

function unmark() {
  const at = marked ? marks.indexOf(marked) : -1;
  if (at >= 0) marks.splice(at, 1);
  CSS.highlights?.set("memnoter", new Highlight(...marks));
}

type Saved = { error?: string; place?: string; title?: string; copying?: boolean };

async function save(type: "bubble:reference" | "bubble:highlight", text: string) {
  const range = selected!.cloneRange();
  reporting = true;
  show(message("Saving…"));
  const reply: Saved = await chrome.runtime.sendMessage({ type, text });
  if (reply.error) {
    show(message(reply.error));
    return hideIn(6000);
  }
  mark(range);
  getSelection()?.removeAllRanges();
  const undo = button("Undo", async () => {
    const undone: Saved = await chrome.runtime.sendMessage({ type: "bubble:undo" });
    if (!undone.error) unmark();
    show(message(undone.error ?? "Removed"));
    hideIn(2000);
  }, "link");
  const done = message(
    type === "bubble:reference" ? `Referenced in ${reply.place}` : `Highlighted in ${reply.place}`,
    reply.copying ? "Saving page copy…" : "",
  );
  const change = button("Change", async () => {
    const opened: Saved = await chrome.runtime.sendMessage({ type: "bubble:change" });
    if (opened.error) show(message("Click the Memnoter icon to choose another place"));
    hideIn(4000);
  }, "link");
  show(done, ...(type === "bubble:reference" ? [change] : []), undo);
  hideIn(8000);
}

/** Text a person is writing is not a source. */
function editable(node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement;
  return !!element?.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])") ||
    !!(element as HTMLElement | null | undefined)?.isContentEditable || document.designMode === "on";
}

let ready: { at: number; answer: Promise<{ ready: boolean; hint?: string }> } | undefined;

/** The popup's switch; off until the person turns it on. */
let enabled = false;
const settled = chrome.storage.local.get<{ bubble?: boolean }>("bubble").then((stored) => void (enabled = !!stored.bubble));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !changes.bubble) return;
  enabled = !!changes.bubble.newValue;
  if (!enabled) hide();
});

async function offer() {
  await settled;
  if (!enabled) return;
  const selection = getSelection();
  const text = selection?.toString().trim();
  const field = document.activeElement?.matches("input, textarea, select") ?? false;
  if (!selection?.rangeCount || !text || field || editable(selection.anchorNode)) {
    if (!reporting) hide();
    return;
  }
  if (!ready || Date.now() - ready.at > 5000) ready = { at: Date.now(), answer: chrome.runtime.sendMessage({ type: "bubble:ready" }) };
  const answer = await ready.answer;
  if (getSelection()?.toString().trim() !== text) return;
  selected = selection.getRangeAt(0).cloneRange();
  reporting = false;
  clearTimeout(timer);
  if (answer.ready) {
    show(
      button("Reference", () => void save("bubble:reference", text)),
      button("Highlight", () => void save("bubble:highlight", text)),
    );
  } else if (answer.hint) {
    reporting = true;
    show(message(answer.hint));
    hideIn(5000);
  }
}

const inBubble = (event: Event) => !!host && event.composedPath().includes(host);
const soon = (event: Event) => {
  if (!inBubble(event)) setTimeout(() => void offer().catch(hide), 0);
};
addEventListener("mouseup", soon, true);
addEventListener("keyup", (event) => {
  if (event.key === "Escape") hide();
  else if (event.shiftKey || event.key === "Shift" || event.key.toLowerCase() === "a") soon(event);
}, true);
addEventListener("mousedown", (event) => {
  if (!inBubble(event) && !reporting) hide();
}, true);
addEventListener("scroll", () => {
  if (!reporting) hide();
}, { capture: true, passive: true });

chrome.runtime.onMessage.addListener((incoming: CopyStatus | { type: "mark" }, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  if (incoming.type === "mark") {
    const selection = getSelection();
    if (selection?.rangeCount && !selection.isCollapsed) mark(selection.getRangeAt(0).cloneRange());
    return;
  }
  const detail = reporting ? box?.querySelector("small") : null;
  if (!detail || incoming.type !== "copy") return;
  detail.textContent = incoming.message;
  detail.hidden = false;
  hideIn(6000);
});
