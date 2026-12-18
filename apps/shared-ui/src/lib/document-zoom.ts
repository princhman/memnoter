// Only explicit zoom choices are local preferences. Fit follows the current pane.
export function readDocumentZoom(id?: string): number | null {
  if (!id) return null;
  try {
    const value = Number(localStorage.getItem(`document-zoom:${id}`));
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch { return null; }
}

export function saveDocumentZoom(id: string | undefined, zoom: number | null) {
  if (!id) return;
  try {
    const key = `document-zoom:${id}`;
    if (zoom === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(zoom));
  } catch { /* Zoom remains usable without local storage. */ }
}
