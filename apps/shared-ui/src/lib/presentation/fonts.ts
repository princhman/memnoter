import { defineFontResolver, loadFonts, type LoadFontsResult } from "@pptx-editor.dev/core/editor";
const carlito = new URL("../../assets/presentation-fonts/Carlito-Regular.ttf", import.meta.url).href;
const carlitoBold = new URL("../../assets/presentation-fonts/Carlito-Bold.ttf", import.meta.url).href;
const carlitoItalic = new URL("../../assets/presentation-fonts/Carlito-Italic.ttf", import.meta.url).href;
const carlitoBoldItalic = new URL("../../assets/presentation-fonts/Carlito-BoldItalic.ttf", import.meta.url).href;
const caladea = new URL("../../assets/presentation-fonts/Caladea-Regular.ttf", import.meta.url).href;
const caladeaBold = new URL("../../assets/presentation-fonts/Caladea-Bold.ttf", import.meta.url).href;
const caladeaItalic = new URL("../../assets/presentation-fonts/Caladea-Italic.ttf", import.meta.url).href;
const caladeaBoldItalic = new URL("../../assets/presentation-fonts/Caladea-BoldItalic.ttf", import.meta.url).href;

const files = {
  Calibri: [carlito, carlitoBold, carlitoItalic, carlitoBoldItalic],
  'Calibri Light': [carlito, carlitoBold, carlitoItalic, carlitoBoldItalic],
  Cambria: [caladea, caladeaBold, caladeaItalic, caladeaBoldItalic],
  Corbel: [carlito, carlitoBold, carlitoItalic, carlitoBoldItalic],
};
type Family = keyof typeof files;
const names = new Map<string, Family>([['calibri', 'Calibri'], ['calibri light', 'Calibri Light'], ['cambria', 'Cambria'], ['corbel', 'Corbel']]);
const loaded = new Map<Family, Promise<LoadFontsResult>>();
function loadFamily(family: Family) {
  const existing = loaded.get(family); if (existing) return existing;
  const next = loadFonts({ sources: files[family].map((url, index) => ({ url, family, weight: index % 2 ? 700 : 400, style: index >= 2 ? 'italic' : 'normal' })) });
  loaded.set(family, next);
  void next.then(result => { if (result.failures.length) loaded.delete(family); }, () => loaded.delete(family));
  return next;
}
// Browser font checks accept fontconfig aliases (Calibri can mean Arial). Bind
// authored names to verified local bytes for identical measurement and paint.
export const presentationFonts = defineFontResolver(async request => {
  request.signal?.throwIfAborted();
  const families = [...new Set([request.defaultFamily, ...request.families].flatMap(name => {
    const family = names.get(name.toLowerCase()); return family ? [family] : [];
  }))];
  const results = await Promise.all(families.map(loadFamily));
  request.signal?.throwIfAborted();
  return { sources: results.flatMap(result => result.sources), failures: results.flatMap(result => result.failures) };
});
export function preloadPresentationFonts() {
  return Promise.allSettled([...names.values()].map(loadFamily));
}
