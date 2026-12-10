// Body-level table overlays must respect both the wrapper's horizontal scroll
// and the note pane's vertical viewport.
export function tableViewport(table: HTMLTableElement) {
  let left = 0, right = window.innerWidth, top = 0, bottom = window.innerHeight;
  for (let parent = table.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const clipX = /(auto|scroll|hidden|clip)/.test(style.overflowX);
    const clipY = /(auto|scroll|hidden|clip)/.test(style.overflowY);
    if (!clipX && !clipY) continue;
    const bounds = parent.getBoundingClientRect();
    if (clipX) { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right); }
    if (clipY) { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom); }
  }
  return { left, right, top, bottom };
}
