import { flip, shift, size } from "@floating-ui/dom";
import type { Editor } from "@tiptap/core";

export function refreshSuggestionLayout(container: HTMLElement) {
  // A native overlay can shrink the usable space without resizing the
  // scroll container. Notify Floating UI's overflow-ancestor listener.
  container.dispatchEvent(new Event("resize"));
}

// Native toolbars cover the WebView without necessarily resizing it.
// Use one flip decision with those insets for slash, mention and LaTeX menus.
export function suggestionLayout(editor: Editor, verticalPadding = 8) {
  const padding = () => {
    const style = getComputedStyle(editor.view.dom);
    const bottom = parseFloat(style.getPropertyValue("--bottom-inset")) || parseFloat(style.getPropertyValue("--native-bottom-inset")) || 0;
    // Floating UI already clips to the visual viewport. Only reserve the
    // portion of the native keyboard/toolbar overlap still inside it.
    const viewport = window.visualViewport;
    const clipped = bottom && viewport
      ? Math.max(0, document.documentElement.clientHeight - viewport.height - viewport.offsetTop)
      : 0;
    return {
      top: 8 + (parseFloat(style.getPropertyValue("--top-inset")) || 0),
      bottom: 8 + Math.max(0, bottom - clipped),
      left: 8, right: 8,
    };
  };
  return {
    flip: false,
    floatingUi: { middleware: [
      flip(() => ({ padding: padding(), crossAxis: false })),
      shift({ padding: 8 }),
      size(() => ({ padding: padding(), apply({ availableHeight, elements }) {
        elements.floating.style.setProperty("--suggestion-max-height", `${Math.max(0, availableHeight - verticalPadding)}px`);
      } })),
    ] },
  };
}
