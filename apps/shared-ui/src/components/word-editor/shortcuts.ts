import { useEffect, useLayoutEffect, useRef } from "react";
import { FIND_EVENT, usesNativeMenuShortcuts } from "@/lib/app-events";
import { registerCommand } from "@/lib/commands";
import { IS_APPLE } from "@/lib/platform";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";
import { isWriteAdmitted } from "@/lib/write-lifecycle";
import type { WordControlsProps } from "./toolbar/shared";

const sharedKeys = (id: string) => action(id).keys;

export const wordKeys = {
  undo: sharedKeys("history.undo"),
  redo: sharedKeys("history.redo"),
  bold: sharedKeys("text.bold"),
  italic: sharedKeys("text.italic"),
  underline: sharedKeys("text.underline"),
  strike: sharedKeys("text.strike"),
  link: sharedKeys("link.edit"),
  bullets: sharedKeys("list.bullet"),
  numbering: sharedKeys("list.ordered"),
  checklist: "Mod-Shift-9",
  alignLeft: "Mod-Shift-l",
  alignCenter: "Mod-e",
  alignRight: "Mod-r",
  alignJustify: "Mod-j",
  indentMore: "Mod-Shift-]",
  indentLess: "Mod-Shift-[",
  fontLarger: "Mod-Shift-.",
  fontSmaller: "Mod-Shift-,",
  subscript: "Mod-Alt-=",
  superscript: "Mod-Alt-Shift-=",
  clearFormatting: "Mod-\\",
  pastePlain: "Mod-Shift-v",
  pageBreak: "Mod-Enter",
  image: sharedKeys("block.image"),
  table: sharedKeys("block.table"),
  caption: "Mod-Alt-Shift-b",
  comment: "Mod-Alt-m",
  footnote: "Mod-Alt-Shift-g",
  endnote: "Mod-Alt-Shift-e",
  find: sharedKeys("find.open"),
  replace: sharedKeys("find.replace"),
  nextMatch: sharedKeys("find.next"),
  previousMatch: sharedKeys("find.previous"),
} as const;

export const wordStyleKeys = Array.from({ length: 7 }, (_, level) =>
  sharedKeys(level === 0 ? "block.text" : `heading.${level}`),
);

const physicalPunctuation: Record<string, string> = {
  "[": "BracketLeft", "]": "BracketRight", ",": "Comma", ".": "Period",
  "=": "Equal", "\\": "Backslash",
};

export function matchesWordShortcut(event: KeyboardEvent, keys: string) {
  if ((IS_APPLE ? event.ctrlKey : event.metaKey) || event.getModifierState("AltGraph")) return false;
  const key = keys.split("-").at(-1)!;
  // Shift and Option can change the reported character on WebKit.
  const code = /^\d$/.test(key) ? `Digit${key}` : physicalPunctuation[key];
  return matchesShortcut(event, keys) ||
    (!!code && event.code === code && matchesShortcut({ key, code, metaKey: event.metaKey,
      ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey } as KeyboardEvent, keys));
}

type WordAction = {
  id: string;
  title: string;
  keys: string;
  run: () => void | Promise<void>;
  available?: boolean;
  readOnly?: boolean;
  repeatable?: boolean;
  folioBinding?: boolean;
};

const overlay = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-editor-context-menu]';
const field = 'input, textarea, select, [role="textbox"], [contenteditable]:not([contenteditable="false"])';

export function useWordShortcuts(editor: WordControlsProps["editor"], ready: boolean, actions: WordAction[]) {
  const latest = useRef(actions);
  useLayoutEffect(() => { latest.current = actions; }, [actions]);
  const availability = actions.filter(command => command.available !== false).map(command => command.id).join(" ");

  useEffect(() => {
    if (!ready) return;
    const viewFor = (target: EventTarget | null) => {
      const view = editor.current?.getEditorRef()?.getActiveView();
      if (!view || view.isDestroyed || !view.dom.isConnected || view.dom.closest("[inert], [hidden]")) return;
      if (!(target instanceof Element) || !view.dom.contains(target) || target.closest(overlay)) return;
      const input = target.closest(field);
      if (input && input !== view.dom) return;
      return view;
    };
    const allowed = (command: WordAction) => {
      const view = viewFor(document.activeElement);
      return !!view && !view.composing && command.available !== false &&
        (command.readOnly || (view.editable && isWriteAdmitted()));
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || !viewFor(event.target)) return;
      const command = latest.current.find(entry => matchesWordShortcut(event, entry.keys));
      if (!command || command.folioBinding || !allowed(command)) return;
      if (command.id === "find" && usesNativeMenuShortcuts()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat || command.repeatable) void command.run();
    };
    const nativeFind = (event: Event) => {
      const command = latest.current.find(entry => entry.id === "find");
      if (!command || !allowed(command)) return;
      event.stopImmediatePropagation();
      void command.run();
    };

    let unregister: (() => void)[] = [];
    let registeredFor: Element | null = null;
    const sync = () => {
      const target = document.activeElement;
      // Keep the editor commands while the palette holds focus. Its activation
      // restores the editor's focus before invoking a command.
      if (target?.closest('[role="dialog"]')?.querySelector('input[aria-label="Search modules and commands"]')) return;
      if (target === registeredFor) return;
      registeredFor = target;
      unregister.forEach(remove => remove());
      unregister = latest.current.filter(allowed).map(command => registerCommand({
        id: `word.${command.id}`, title: command.title, shortcut: formatKeys(command.keys),
        run: () => {
          const current = latest.current.find(entry => entry.id === command.id);
          if (current && allowed(current)) return current.run();
        },
      }));
    };
    const focusOut = () => queueMicrotask(() => { if (!disposed) sync(); });
    let disposed = false;
    sync();
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", focusOut);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener(FIND_EVENT, nativeFind, true);
    return () => {
      disposed = true;
      unregister.forEach(remove => remove());
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", focusOut);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener(FIND_EVENT, nativeFind, true);
    };
  }, [editor, ready, availability]);
}
