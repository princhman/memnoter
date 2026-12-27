import type { KeyboardEvent } from "react";

// Both the PDF strip and document palettes can wrap. Follow the displayed
// rows, including a shorter last row, rather than assuming ten columns.
export function navigateColours(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || !button.matches(".colour-swatch")) return;
  const buttons = Array.from(button.parentElement!.querySelectorAll<HTMLButtonElement>(":scope > .colour-swatch"));
  const index = buttons.indexOf(button);
  if (index < 0) return;
  const nextRow = buttons.findIndex(item => item.offsetTop !== buttons[0].offsetTop);
  const columns = nextRow < 0 ? buttons.length : nextRow;
  const start = index - index % columns;
  let next: number;
  switch (event.key) {
    case "ArrowLeft": next = index - 1; break;
    case "ArrowRight": next = index + 1; break;
    case "ArrowUp": next = index - columns; break;
    case "ArrowDown": next = start + columns < buttons.length ? Math.min(index + columns, buttons.length - 1) : index; break;
    case "Home": next = start; break;
    case "End": next = Math.min(start + columns, buttons.length) - 1; break;
    default: return;
  }
  if (next < 0 && event.key === "ArrowLeft") return;
  event.preventDefault();
  event.stopPropagation();
  buttons[next]?.focus();
}
