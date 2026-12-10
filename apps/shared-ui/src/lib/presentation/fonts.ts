import { defineFontResolver, loadFonts } from "@pptx-editor.dev/core/editor";
import carlito from "@/assets/presentation-fonts/Carlito-Regular.ttf?url";
import carlitoBold from "@/assets/presentation-fonts/Carlito-Bold.ttf?url";
import carlitoItalic from "@/assets/presentation-fonts/Carlito-Italic.ttf?url";
import carlitoBoldItalic from "@/assets/presentation-fonts/Carlito-BoldItalic.ttf?url";
import caladea from "@/assets/presentation-fonts/Caladea-Regular.ttf?url";
import caladeaBold from "@/assets/presentation-fonts/Caladea-Bold.ttf?url";
import caladeaItalic from "@/assets/presentation-fonts/Caladea-Italic.ttf?url";
import caladeaBoldItalic from "@/assets/presentation-fonts/Caladea-BoldItalic.ttf?url";

function installed(family: string) {
  if (typeof document === "undefined") return false;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return false;
  const widths = ["monospace", "serif"].map(fallback => {
    context.font = `72px "${family.replace(/"/g, '')}", ${fallback}`;
    return context.measureText("mmmmmmWWWiii0123456789").width;
  });
  return widths[0] === widths[1];
}

// Declare the substitutes as the requested families so browser paint and shaped
// measurement use the same local bytes. No CDN or relative prebundle URLs.
export const presentationFonts = defineFontResolver(async request => {
  const families = [...new Set([request.defaultFamily, ...request.families])].filter(family => /^(calibri(?: light)?|cambria|corbel)$/i.test(family) && !installed(family));
  return loadFonts({ signal: request.signal, sources: families.flatMap(family => {
    const urls = /^cambria$/i.test(family) ? [caladea, caladeaBold, caladeaItalic, caladeaBoldItalic] : [carlito, carlitoBold, carlitoItalic, carlitoBoldItalic];
    return urls.map((url, index) => ({ url, family, weight: index % 2 ? 700 : 400, style: index >= 2 ? "italic" as const : "normal" as const }));
  }) });
});
