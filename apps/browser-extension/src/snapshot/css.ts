import { resolveUrl, type Resources } from "./resources.ts";

// Comments and strings are matched so that nothing inside them is rewritten.
const TOKEN =
  /\/\*[\s\S]*?\*\/|@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s;)"']+))\s*\)?([^;]*);|url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^)"'\s]*))\s*\)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/gi;

const FONT_FACE = /@font-face\s*\{(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^}"'])*\}/gi;

function covers(range: string, used: Set<number>) {
  return range.split(",").some((part) => {
    const match = part.trim().match(/^u\+([0-9a-f?]+)(?:-([0-9a-f]+))?$/i);
    if (!match) return true;
    const from = parseInt(match[1].replace(/\?/g, "0"), 16);
    const to = parseInt(match[2] ?? match[1].replace(/\?/g, "f"), 16);
    for (const point of used) if (point >= from && point <= to) return true;
    return false;
  });
}

/** Drop subsets the page never uses, and keep one format of each face. */
function trimFonts(css: string, used: Set<number>) {
  return css.replace(FONT_FACE, (face) => {
    const range = face.match(/unicode-range\s*:\s*([^;}]+)/i)?.[1];
    if (range && !covers(range, used)) return "";
    const sources = [...face.matchAll(/url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)(?:\s*format\([^)]*\))?(?:\s*tech\([^)]*\))?/gi)].map((m) => m[0]);
    if (sources.length < 2) return face;
    const best = sources.find((source) => /woff2/i.test(source)) ?? sources.find((source) => /woff/i.test(source)) ?? sources[0];
    // The last src declaration wins, so earlier fallbacks can go.
    return face.replace(/(?<![\w-])src\s*:(?:url\((?:"[^"]*"|'[^']*'|[^)]*)\)|"[^"]*"|'[^']*'|[^;}"'])*;?/gi, "").replace(/\}$/, `;src:${best};}`);
  });
}

/** Inline every import, image and font a stylesheet refers to. */
export async function inlineCss(css: string, base: string, resources: Resources, used: Set<number>, seen: Set<string> = new Set()): Promise<string> {
  const source = trimFonts(css, used);
  const parts: (string | Promise<string>)[] = [];
  let end = 0;
  for (const match of source.matchAll(TOKEN)) {
    parts.push(source.slice(end, match.index));
    end = match.index + match[0].length;
    const [token, double, single, bare, conditions, quoted, apostrophed, plain] = match;
    if (/^@import/i.test(token)) {
      const url = resolveUrl(double ?? single ?? bare ?? "", base);
      parts.push(url ? importRule(url, conditions.trim(), resources, used, seen) : "");
    } else if (/^url\(/i.test(token)) {
      const value = (quoted ?? apostrophed ?? plain ?? "").replace(/\\(["'()\\])/g, "$1");
      const url = value && !value.startsWith("#") && !value.startsWith("data:") ? resolveUrl(value, base) : null;
      parts.push(url ? resources.dataUrl(url).then((data) => `url("${data ?? "data:,"}")`) : token);
    } else {
      parts.push(token);
    }
  }
  parts.push(source.slice(end));
  return (await Promise.all(parts)).join("");
}

async function importRule(url: string, conditions: string, resources: Resources, used: Set<number>, seen: Set<string>) {
  if (seen.has(url) || seen.size > 40) return "";
  const text = await resources.text(url);
  if (text === null) return "";
  let css = await inlineCss(text, url, resources, used, new Set([...seen, url]));
  const layer = conditions.match(/^layer(?:\(([^)]*)\))?/i);
  let rest = conditions;
  if (layer) {
    css = `@layer ${layer[1] ?? ""}{${css}}`;
    rest = rest.slice(layer[0].length).trim();
  }
  const supports = rest.match(/^supports\(((?:[^()]|\([^()]*\))*)\)/i);
  if (supports) {
    css = `@supports (${supports[1]}){${css}}`;
    rest = rest.slice(supports[0].length).trim();
  }
  return rest ? `@media ${rest}{${css}}` : css;
}
