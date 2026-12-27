import { isNativeHost, postNativeEvent } from "./backend";
export { documentDisplayName as documentName } from "./document-kinds";
export function parsePage(value: string, count: number): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 && page <= count ? page : null;
}
export function visiblePages(heights: number[], top: number, height: number, overscan = 1) {
  let offset = 0;
  const visible: number[] = [];
  heights.forEach((size, index) => {
    if (offset + size >= top && offset <= top + height) visible.push(index);
    offset += size;
  });
  if (!visible.length) return [];
  return Array.from({ length: Math.min(heights.length - 1, visible[visible.length - 1] + overscan) - Math.max(0, visible[0] - overscan) + 1 }, (_, i) => Math.max(0, visible[0] - overscan) + i);
}
/** `width` is the pane the zoom was chosen for. */
export function parsePdfView(value: unknown): { page: number; zoom: number; horizontal?: number; vertical?: number; width?: number } {
  if (typeof value !== "object" || value === null) return { page: 1, zoom: 1 };
  return {
    ...("vertical" in value && typeof value.vertical === "number" && Number.isFinite(value.vertical) && value.vertical >= 0 && value.vertical <= 1 ? { vertical: value.vertical } : {}),
    ...("horizontal" in value && typeof value.horizontal === "number" && Number.isFinite(value.horizontal) && value.horizontal >= 0 ? { horizontal: value.horizontal } : {}),
    ...("width" in value && typeof value.width === "number" && Number.isFinite(value.width) && value.width > 0 ? { width: value.width } : {}),
    page: "page" in value && typeof value.page === "number" && Number.isSafeInteger(value.page) && value.page > 0 ? value.page : 1,
    zoom: "zoom" in value && typeof value.zoom === "number" && Number.isFinite(value.zoom) ? Math.max(0.25, Math.min(3, value.zoom)) : 1,
  };
}
declare global {
  interface Window { __memnoterPdfViewState?: Record<string, unknown>; }
}
export function readPdfView(id: string) {
  let raw: unknown = isNativeHost() ? window.__memnoterPdfViewState?.[id] : undefined;
  if (raw === undefined) {
    try { raw = JSON.parse(localStorage.getItem(`pdf-view:${id}`) ?? "null"); }
    catch { raw = null; }
  }
  const hasZoom = !!raw && typeof raw === "object" && "zoom" in raw &&
    typeof raw.zoom === "number" && Number.isFinite(raw.zoom) && raw.zoom > 0;
  return { ...parsePdfView(raw), hasZoom };
}

export function writePdfView(id: string, view: { page: number; zoom: number; horizontal?: number; vertical?: number; width?: number }) {
  const value = parsePdfView(view);
  try { localStorage.setItem(`pdf-view:${id}`, JSON.stringify(value)); } catch { /* Native hosts also persist through UserDefaults. */ }
  if (isNativeHost()) {
    (window.__memnoterPdfViewState ??= {})[id] = value;
    postNativeEvent("pdfViewState", { documentId: id, ...value });
  }
}

export type PdfPaneState = { open: boolean; width: number; splitRatio?: number; active: string | null };
export function parsePdfPane(value: unknown): PdfPaneState {
  if (typeof value !== "object" || value === null) return { open: false, width: 420, active: null };
  return {
    ...("splitRatio" in value && typeof value.splitRatio === "number" && value.splitRatio > 0 && value.splitRatio < 1 ? { splitRatio: value.splitRatio } : {}),
    open: "open" in value && value.open === true,
    width: "width" in value && typeof value.width === "number" && Number.isFinite(value.width) ? Math.max(320, Math.min(4000, value.width)) : 420,
    active: "active" in value && typeof value.active === "string" ? value.active : null,
  };
}
