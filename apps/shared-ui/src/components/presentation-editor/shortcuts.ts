import { useEffect, type RefObject } from "react";
import type { EditorCommand, EditorSnapshot } from "@pptx-editor.dev/core/contracts";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { FIND_EVENT } from "@/lib/app-events";
import { registerCommand } from "@/lib/commands";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";

type Scope = "editor" | "canvas" | "slides";
type Control = "link" | "image" | "shape" | "table" | "present" | "presentStart" | "print" | "save" | "fit" | "zoomIn" | "zoomOut" | "actualSize" | "find" | "replace" | "previousSlide" | "nextSlide";
type Binding = {
  id: string;
  title: string;
  keys: string;
  aliases?: string[];
  scope: Scope;
  command?: EditorCommand | ((snapshot: EditorSnapshot, rail: boolean) => EditorCommand | undefined);
  control?: Control;
  builtIn?: boolean;
};
export type PresentationShortcutControls = Record<Control, () => void>;

function edit(id: string, title: string, keys: string, command: NonNullable<Binding["command"]>, options?: Partial<Pick<Binding, "scope" | "aliases" | "builtIn">>): Binding {
  return { id, title, keys, command, scope: "canvas", ...options };
}

const slideIndices = (snapshot: EditorSnapshot, rail: boolean) => rail ? snapshot.selectedSlides : [snapshot.currentSlide];

export function moveSlideCommand(snapshot: EditorSnapshot, rail: boolean, step: -1 | 1): EditorCommand | undefined {
  const indices = [...slideIndices(snapshot, rail)].sort((a, b) => a - b);
  if (!indices.length) return;
  const edge = indices[step < 0 ? 0 : indices.length - 1];
  if (edge + step < 0 || edge + step >= snapshot.slides.length) return;
  const section = snapshot.sections?.find(section => edge + step >= section.firstSlide && edge + step < section.firstSlide + section.slideCount);
  const to = step < 0 ? edge - 1 : edge - indices.length + 2;
  return { type: "moveSlides", indices, to, section: section?.id };
}

const bindings: readonly Binding[] = [
  edit("bold", "Bold", action("text.bold").keys, { type: "toggleBold" }, { builtIn: true }),
  edit("italic", "Italic", action("text.italic").keys, { type: "toggleItalic" }, { builtIn: true }),
  edit("underline", "Underline", action("text.underline").keys, { type: "toggleUnderline" }, { builtIn: true }),
  edit("strike", "Strikethrough", action("text.strike").keys, { type: "toggleStrike" }),
  edit("bullets", "Bulleted list", action("list.bullet").keys, { type: "toggleBullets" }),
  edit("numbering", "Numbered list", action("list.ordered").keys, { type: "toggleNumbering" }),
  edit("indent", "Increase list level", "Mod-Alt-ArrowRight", { type: "indent", direction: 1 }),
  edit("outdent", "Decrease list level", "Mod-Alt-ArrowLeft", { type: "indent", direction: -1 }),
  edit("clearFormatting", "Clear formatting", "Mod-\\", { type: "clearFormatting" }, { builtIn: true }),
  edit("alignLeft", "Align text left", "Mod-l", { type: "setAlign", align: "l" }, { builtIn: true }),
  edit("alignCenter", "Align text centre", "Mod-e", { type: "setAlign", align: "ctr" }, { builtIn: true }),
  edit("alignRight", "Align text right", "Mod-r", { type: "setAlign", align: "r" }, { builtIn: true }),
  edit("alignJustify", "Justify text", "Mod-j", { type: "setAlign", align: "just" }, { builtIn: true }),
  edit("growFont", "Increase font size", "Mod-Shift-.", { type: "stepFontSize", direction: 1 }, { builtIn: true }),
  edit("shrinkFont", "Decrease font size", "Mod-Shift-,", { type: "stepFontSize", direction: -1 }, { builtIn: true }),
  edit("superscript", "Superscript", "Mod-Alt-Shift-=", { type: "toggleSuperscript" }),
  edit("subscript", "Subscript", "Mod-Alt-=", { type: "toggleSubscript" }),
  edit("newSlide", "New slide", "Mod-Alt-Enter", { type: "addSlide" }, { scope: "editor", aliases: ["Control-m"] }),
  edit("duplicateSlide", "Duplicate slide", "Mod-Alt-Shift-Enter", (s, rail) => ({ type: "duplicateSlides", indices: slideIndices(s, rail) }), { scope: "slides" }),
  edit("deleteSlide", "Delete slide", "Delete", (s, rail) => rail ? { type: "deleteSlides", indices: s.selectedSlides } : undefined, { scope: "slides", aliases: ["Backspace"] }),
  edit("deleteCurrentSlide", "Delete current slide", "Mod-Alt-Backspace", (s, rail) => rail ? undefined : { type: "deleteSlides", indices: [s.currentSlide] }, { scope: "slides" }),
  edit("moveSlideUp", "Move slide up", "Alt-Shift-ArrowUp", (s, rail) => moveSlideCommand(s, rail, -1), { scope: "slides" }),
  edit("moveSlideDown", "Move slide down", "Alt-Shift-ArrowDown", (s, rail) => moveSlideCommand(s, rail, 1), { scope: "slides" }),
  edit("textBox", "Text box", "Mod-Alt-Shift-b", { type: "insertTextBox" }, { scope: "editor" }),
  edit("group", "Group", "Mod-g", { type: "group" }, { builtIn: true }),
  edit("ungroup", "Ungroup", "Mod-Shift-g", { type: "ungroup" }, { builtIn: true }),
  edit("duplicate", "Duplicate object", "Mod-Alt-Shift-Enter", { type: "duplicate" }),
  edit("delete", "Delete object", "Delete", { type: "delete" }, { builtIn: true }),
  edit("front", "Bring to front", "Mod-Alt-Shift-PageUp", { type: "order", move: "front" }),
  edit("back", "Send to back", "Mod-Alt-Shift-PageDown", { type: "order", move: "back" }),
  edit("forward", "Bring forward", "Mod-Shift-PageUp", { type: "order", move: "forward" }),
  edit("backward", "Send backward", "Mod-Shift-PageDown", { type: "order", move: "backward" }),
  edit("undo", "Undo", action("history.undo").keys, { type: "undo" }, { scope: "editor", builtIn: true }),
  edit("redo", "Redo", action("history.redo").keys, { type: "redo" }, { scope: "editor", builtIn: true }),
  { id: "link", title: "Link", keys: "Mod-Shift-k", scope: "canvas", control: "link" },
  { id: "image", title: "Image", keys: action("block.image").keys, scope: "editor", control: "image" },
  { id: "shape", title: "Shape", keys: "Mod-Alt-Shift-g", scope: "editor", control: "shape" },
  { id: "table", title: "Table", keys: action("block.table").keys, scope: "editor", control: "table" },
  { id: "present", title: "Present", keys: "Shift-F5", aliases: ["Mod-Enter"], scope: "editor", control: "present" },
  { id: "presentStart", title: "Present from beginning", keys: "F5", aliases: ["Mod-Shift-Enter"], scope: "editor", control: "presentStart" },
  { id: "print", title: "Print / Save as PDF", keys: "Mod-p", scope: "editor", control: "print" },
  { id: "save", title: "Save presentation", keys: "Mod-s", scope: "editor", control: "save" },
  { id: "zoomIn", title: "Zoom in", keys: "Mod-=", scope: "editor", control: "zoomIn" },
  { id: "zoomOut", title: "Zoom out", keys: "Mod-−", scope: "editor", control: "zoomOut" },
  { id: "actualSize", title: "Actual size", keys: "Mod-0", scope: "editor", control: "actualSize" },
  { id: "fit", title: "Fit slide", keys: "Mod-Shift-0", scope: "editor", control: "fit" },
  { id: "previousSlide", title: "Previous slide", keys: "PageUp", scope: "slides", control: "previousSlide" },
  { id: "nextSlide", title: "Next slide", keys: "PageDown", scope: "slides", control: "nextSlide" },
  { id: "find", title: "Find in presentation", keys: action("find.open").keys, scope: "editor", control: "find" },
  { id: "replace", title: "Find and replace", keys: action("find.replace").keys, aliases: ["Control-h"], scope: "editor", control: "replace" },
];

export function stepPresentationZoom(editor: PptxEditorInstance, direction: -1 | 1) {
  editor.setZoom((Math.round(editor.snapshot().zoom * 100) + direction * 10) / 100);
}

export function presentationHint(id: string) {
  return formatOptional(bindings.find(binding => binding.id === id)?.keys);
}

export function presentationCommandHint(command: EditorCommand) {
  const value = command as unknown as Record<string, unknown>;
  const binding = bindings.find(({ command: candidate }) => candidate && typeof candidate !== "function" &&
    Object.entries(candidate).every(([key, expected]) => value[key] === expected));
  return formatOptional(binding?.keys ?? (command.type === "duplicateSlides" ? "Mod-Alt-Shift-Enter" : command.type === "deleteSlides" ? "Delete" : undefined));
}

function formatOptional(keys: string | undefined) {
  return keys ? formatKeys(keys) : undefined;
}

const blocked = '[data-editor-context-menu], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="search"], [role="combobox"], input, select, textarea:not(.pptx-surface__input), [contenteditable]:not([contenteditable="false"])';
const railSelector = ".presentation-slide-list";
const canvasSelector = ".presentation-canvas";

function resolve(binding: Binding, editor: PptxEditorInstance, rail: boolean, canvas: boolean) {
  const snapshot = editor.snapshot();
  if (snapshot.status !== "ready" || (binding.scope === "canvas" && !canvas) ||
      (binding.scope === "slides" && !(rail || (canvas && snapshot.selection.kind === "none")))) return;
  if (binding.control) {
    if (binding.control === "previousSlide" && snapshot.currentSlide <= 0) return;
    if (binding.control === "nextSlide" && snapshot.currentSlide >= snapshot.slides.length - 1) return;
    if (binding.control === "link" && !editor.can({ type: "setLink", url: "https://example.com" }).ok) return;
    if (["image", "shape", "table", "replace"].includes(binding.control) && snapshot.mode === "view") return;
    return { control: binding.control };
  }
  const command = typeof binding.command === "function" ? binding.command(snapshot, rail) : binding.command;
  if (command && snapshot.mode === "edit" && editor.can(command).ok) return { command };
}

function matches(event: KeyboardEvent, keys: string) {
  if (keys.startsWith("Control-")) return event.ctrlKey && !event.metaKey && matchesShortcut(event, keys.replace("Control-", "Mod-"));
  if (matchesShortcut(event, keys)) return true;
  if (keys === "Mod-−") return (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key === "-";
  if (keys === "Mod-=" && event.key === "+" && !event.altKey) return event.metaKey || event.ctrlKey;
  // Option and Shift can change the reported character on the equals key.
  if (keys.endsWith("-=") && event.code === "Equal") return (event.metaKey || event.ctrlKey) &&
    event.altKey === keys.includes("Alt-") && event.shiftKey === keys.includes("Shift-");
  // Shift changes the character for number-row shortcuts.
  const digit = /-([0-9])$/.exec(keys)?.[1];
  return !!digit && event.code === `Digit${digit}` && (event.metaKey || event.ctrlKey) &&
    event.altKey === keys.includes("Alt-") && event.shiftKey === keys.includes("Shift-");
}

function ownsShortcutTarget(root: HTMLElement, target: EventTarget | null): target is Element {
  return target instanceof Element && target.closest(".presentation-editor") === root && !target.closest(blocked);
}

function run(binding: Binding, editor: PptxEditorInstance, root: HTMLElement, rail: boolean, canvas: boolean, controls: PresentationShortcutControls) {
  const available = resolve(binding, editor, rail, canvas);
  if (!available || editor.hasPendingComposition()) return;
  if (available.control) controls[available.control]();
  else if (available.command && editor.exec(available.command).ok) {
    if (rail) root.querySelector<HTMLElement>(railSelector)?.focus({ preventScroll: true });
    else if (!binding.builtIn) editor.focus();
  }
}

export function handlePresentationShortcut(event: KeyboardEvent, editor: PptxEditorInstance, root: HTMLElement, controls: PresentationShortcutControls) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || editor.hasPendingComposition()) return false;
  const target = event.target;
  if (!ownsShortcutTarget(root, target)) return false;
  const rail = !!target.closest(railSelector), canvas = !!target.closest(canvasSelector);
  const matched = bindings.find(binding => (!binding.builtIn || (!canvas && ["undo", "redo"].includes(binding.id))) &&
    [binding.keys, ...(binding.aliases ?? [])].some(keys => matches(event, keys)) && resolve(binding, editor, rail, canvas));
  if (!matched || (event.repeat && matched.control !== "zoomIn" && matched.control !== "zoomOut")) return false;
  run(matched, editor, root, rail, canvas, controls);
  return true;
}

export function usePresentationCommands(editor: PptxEditorInstance, ref: RefObject<HTMLDivElement | null>, controls: RefObject<PresentationShortcutControls>, suspended: boolean) {
  useEffect(() => {
    const root = ref.current;
    if (!root || suspended) return;
    let active = false;
    let rail = false, canvas = false;
    const registered = new Map<Binding, () => void>();
    const update = () => {
      for (const binding of bindings) {
        if (!active || !resolve(binding, editor, rail, canvas)) {
          registered.get(binding)?.();
          registered.delete(binding);
        } else if (!registered.has(binding)) {
          registered.set(binding, registerCommand({
            id: `presentation.${binding.id}`,
            title: binding.title,
            shortcut: formatKeys(binding.keys),
            run: () => { if (active && root.isConnected) run(binding, editor, root, rail, canvas, controls.current); },
          }));
        }
      }
    };
    const activate = (target: EventTarget | null) => {
      if (ownsShortcutTarget(root, target)) {
        active = true;
        rail = !!target.closest(railSelector);
        canvas = !!target.closest(canvasSelector);
      } else {
        if (!active) return;
        const dialog = target instanceof Element ? target.closest('[role="dialog"]') : null;
        const title = dialog?.getAttribute("aria-labelledby");
        if (title && document.getElementById(title)?.textContent === "Search modules and commands") return;
        active = false;
      }
      update();
    };
    const interaction = (event: Event) => activate(event.target);
    const nativeFind = (event: Event) => {
      if (!ownsShortcutTarget(root, document.activeElement) || editor.snapshot().status !== "ready" ||
          editor.hasPendingComposition()) return;
      event.stopImmediatePropagation();
      controls.current.find();
    };
    let pending = 0;
    const unsubscribe = editor.subscribe(() => {
      if (!active) return;
      window.clearTimeout(pending);
      pending = window.setTimeout(update, 100);
    });
    window.addEventListener(FIND_EVENT, nativeFind, true);
    document.addEventListener("focusin", interaction, true);
    document.addEventListener("pointerdown", interaction, true);
    activate(document.activeElement);
    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(pending);
      window.removeEventListener(FIND_EVENT, nativeFind, true);
      document.removeEventListener("focusin", interaction, true);
      document.removeEventListener("pointerdown", interaction, true);
      registered.forEach(dispose => dispose());
    };
  }, [editor, ref, controls, suspended]);
}
