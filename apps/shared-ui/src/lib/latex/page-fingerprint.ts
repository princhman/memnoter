import { OPS, type PDFPageProxy } from "pdfjs-dist";

// A preview may keep a bitmap only when both its instructions and the embedded
// resources they address match. Unknown resources deliberately redraw. Font ids
// are document-local; their program digests are stable across recompilations.
export async function previewPageFingerprint(page: PDFPageProxy): Promise<string | null> {
  const list = await page.getOperatorList({ renderable: true });
  const resources = new Map<string, string>();
  for (let index = 0; index < list.fnArray.length; index++) {
    if (list.fnArray[index] === OPS.beginMarkedContentProps) return null;
    if (list.fnArray[index] !== OPS.dependency) continue;
    for (const id of list.argsArray[index] as string[]) {
      if (resources.has(id)) continue;
      const fontId = id.split("_path_")[0];
      if (!fontId.startsWith("g_")) return null;
      const font = await new Promise<{ renderFingerprint?: Promise<string> | null; fontMatrix?: unknown; vertical?: boolean; defaultVMetrics?: unknown; remeasure?: boolean; bbox?: unknown; fallbackName?: string; ascent?: number; descent?: number }>(resolve => page.commonObjs.get(fontId, resolve));
      if (!font.renderFingerprint) return null;
      const digest = JSON.stringify([await font.renderFingerprint, font.fontMatrix, font.vertical, font.defaultVMetrics, font.remeasure, font.bbox, font.fallbackName, font.ascent, font.descent]);
      resources.set(id, `${digest}${id.slice(fontId.length)}`);
      resources.set(fontId, digest);
    }
  }
  // A replacer walks every glyph property in JavaScript on every refresh.
  // Let native JSON serialization handle the operator list, then normalize only
  // complete resource string values (never keys or escaped text inside strings).
  const encodedResources = new Map(Array.from(resources, ([id, value]) => [JSON.stringify(id), JSON.stringify(value)]));
  const source = JSON.stringify([page.view, page.rotate, page.userUnit, list.fnArray, list.argsArray])
    .replace(/(?<!\\)"g_(?:[^"\\]|\\.)*"(?!:)/g, value => encodedResources.get(value) ?? value);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}
