import { BubbleMenuView, type BubbleMenuPluginProps } from "@tiptap/extension-bubble-menu";
import { useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

type Props = Omit<BubbleMenuPluginProps, "element"> & {
  ref?: Ref<HTMLDivElement>;
  className: string;
  role?: string;
  "aria-label"?: string;
  onMouseDown?: (event: MouseEvent) => void;
  onContextMenu?: (event: MouseEvent, element: HTMLDivElement) => void;
  children: ReactNode;
};

// Registering and unregistering a ProseMirror plugin recreates every plugin
// view, including the Yjs binding, which renders the whole document again.
// Drive Tiptap's menu view from the same state changes without reconfiguring it.
export function BubbleMenu({
  editor, pluginKey, ref, className, role, "aria-label": label,
  onMouseDown, onContextMenu, children, ...options
}: Props) {
  const [element] = useState(() => document.createElement("div"));
  const menu = useRef<BubbleMenuView | null>(null);
  const latest = useRef(options);
  useImperativeHandle(ref, () => element, [element]);

  useLayoutEffect(() => {
    element.className = className;
    if (role) element.setAttribute("role", role);
    if (label) element.setAttribute("aria-label", label);
    const contextMenu = (event: MouseEvent) => onContextMenu?.(event, element);
    if (onMouseDown) element.addEventListener("mousedown", onMouseDown);
    if (onContextMenu) element.addEventListener("contextmenu", contextMenu);
    return () => {
      if (onMouseDown) element.removeEventListener("mousedown", onMouseDown);
      element.removeEventListener("contextmenu", contextMenu);
    };
  }, [element, className, role, label, onMouseDown, onContextMenu]);

  useLayoutEffect(() => {
    latest.current = options;
    menu.current?.updateOptions(options);
  });

  useLayoutEffect(() => {
    if (editor.isDestroyed) return;
    element.style.visibility = "hidden";
    element.style.position = "absolute";
    let previous = editor.state;
    const update = () => {
      const oldState = previous;
      previous = editor.state;
      menu.current?.update(editor.view, oldState);
    };
    // Update the selection before the menu handles explicit show/hide commands.
    editor.on("transaction", update);
    const view = new BubbleMenuView({ editor, pluginKey, element, view: editor.view, ...latest.current });
    menu.current = view;
    return () => {
      editor.off("transaction", update);
      menu.current = null;
      view.destroy();
      element.remove();
    };
  }, [editor, element, pluginKey]);

  return createPortal(children, element);
}
