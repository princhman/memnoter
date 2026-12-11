import { useEffect, useRef, useState, type RefObject } from "react";
import { Kbd } from "@/components/ui/kbd";
import { IS_APPLE } from "@/lib/platform";
import { FIND_EVENT } from "@/lib/app-events";
import { registerCommand } from "@/lib/commands";
import { action, formatKeys, matchesShortcut } from "@/lib/shortcuts";

const overlays = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-editor-context-menu]';
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

export const hint = (id: string) => formatKeys(action(id).keys);

export function ShortcutHint({ id }: { id: string }) {
  return <Kbd className="ml-auto" aria-hidden>{hint(id)}</Kbd>;
}

type Binding = { id: string; run: () => void; source?: boolean; title?: string };

export function useLatexShortcuts(
  root: RefObject<HTMLDivElement | null>,
  header: RefObject<HTMLDivElement | null>,
  bindings: Binding[],
  nativeFind: () => void,
  recompile: (() => void) | undefined,
) {
  const [active, setActive] = useState(false);
  const latest = useRef(bindings);
  latest.current = bindings;
  const commandIds = JSON.stringify(bindings.map(({ id, title }) => ({ id, title })));

  useEffect(() => {
    const inside = (target: Element) => root.current?.contains(target) || header.current?.contains(target);
    const track = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (inside(target)) setActive(true);
      else if (!target.closest(overlays)) setActive(false);
    };
    setActive(!!document.activeElement && !!inside(document.activeElement));
    document.addEventListener("focusin", track);
    document.addEventListener("pointerdown", track, true);
    return () => {
      document.removeEventListener("focusin", track);
      document.removeEventListener("pointerdown", track, true);
    };
  }, [root, header]);

  useEffect(() => {
    if (!active) return;
    const entries: { id: string; title?: string }[] = JSON.parse(commandIds);
    const unregister = entries.map(({ id, title }) => {
      const entry = action(id);
      // Shared bindings keep their global metadata. The palette needs a
      // descriptive local title and its own runtime entry for each one.
      return registerCommand({
        id: title ? `latex.source.${id}` : id,
        title: title ?? entry.title,
        shortcut: hint(id),
        keywords: ["latex", "tex"],
        run: () => latest.current.find(binding => binding.id === id)?.run(),
      });
    });
    return () => unregister.forEach(remove => remove());
  }, [active, commandIds]);

  useEffect(() => {
    const eligible = (target: Element, inFind = false) => {
      if (!root.current?.contains(target) && !header.current?.contains(target)) return false;
      if (target.closest(overlays)) return false;
      const search = target.closest("[data-latex-find]");
      if (search && !inFind) return false;
      if (target.closest(fields) && !target.closest(".cm-content") && !search) return false;
      return !Array.from(document.querySelectorAll(overlays)).some(
        element => !element.closest(".cm-tooltip") && element.getClientRects().length > 0,
      );
    };
    const find = (event: Event) => {
      const target = document.activeElement;
      if (!target || !target.closest(".cm-content, [data-latex-find]") || !eligible(target, true)) return;
      event.stopImmediatePropagation();
      nativeFind();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
      const target = event.target;
      if (!(target instanceof Element) || !eligible(target)) return;
      const source = !!target.closest(".cm-content");
      const matches = (keys: string) => {
        if (keys.startsWith("Mod-") && (IS_APPLE ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return false;
        // Option-number produces a symbol on macOS, while CodeMirror treats
        // these bindings as physical digit keys.
        const digit = /-([0-9])$/.exec(keys)?.[1];
        return matchesShortcut(event, keys) || !!digit && event.code === `Digit${digit}`
          && (event.metaKey || event.ctrlKey) && event.altKey === keys.includes("Alt-")
          && event.shiftKey === keys.includes("Shift-");
      };
      const binding = bindings.find(({ id, source: sourceOnly }) =>
        (!sourceOnly || source) && matches(action(id).keys),
      );
      // Overleaf's compile chord is local to source. The shared registry
      // owns this chord for PDF quoting in its own editing context.
      const run = source && matches(action("pdf.quote.insert").keys) ? recompile : binding?.run;
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener(FIND_EVENT, find, true);
    window.addEventListener("keydown", keydown, true);
    return () => {
      window.removeEventListener(FIND_EVENT, find, true);
      window.removeEventListener("keydown", keydown, true);
    };
  });
}
