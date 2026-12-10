import { defineFontResolver, loadFonts } from "@pptx-editor.dev/core/editor";
const carlito = new URL("../../assets/presentation-fonts/Carlito-Regular.ttf", import.meta.url).href;
const carlitoBold = new URL("../../assets/presentation-fonts/Carlito-Bold.ttf", import.meta.url).href;
const carlitoItalic = new URL("../../assets/presentation-fonts/Carlito-Italic.ttf", import.meta.url).href;
const carlitoBoldItalic = new URL("../../assets/presentation-fonts/Carlito-BoldItalic.ttf", import.meta.url).href;
const caladea = new URL("../../assets/presentation-fonts/Caladea-Regular.ttf", import.meta.url).href;
const caladeaBold = new URL("../../assets/presentation-fonts/Caladea-Bold.ttf", import.meta.url).href;
const caladeaItalic = new URL("../../assets/presentation-fonts/Caladea-Italic.ttf", import.meta.url).href;
const caladeaBoldItalic = new URL("../../assets/presentation-fonts/Caladea-BoldItalic.ttf", import.meta.url).href;

// Browser font checks accept fontconfig aliases (Calibri can mean Arial). Bind
// authored names to verified local bytes for identical measurement and paint.
export const presentationFonts = defineFontResolver(async request => {
  const families = [...new Set([request.defaultFamily, ...request.families])].filter(family => /^(calibri(?: light)?|cambria|corbel)$/i.test(family));
  return loadFonts({ signal: request.signal, sources: families.flatMap(family => {
    const urls = /^cambria$/i.test(family) ? [caladea, caladeaBold, caladeaItalic, caladeaBoldItalic] : [carlito, carlitoBold, carlitoItalic, carlitoBoldItalic];
    return urls.map((url, index) => ({ url, family, weight: index % 2 ? 700 : 400, style: index >= 2 ? "italic" as const : "normal" as const }));
  }) });
});
