import type { JSONContent } from "@tiptap/core";

// A card is one paragraph of inline content (cards.ts), so Anki's block markup
// is flattened into lines: lists become "- " / "1. " lines and code blocks
// become code-marked lines.

type Mark = { type: string; attrs?: Record<string, unknown> };
export type AnkiImageRef = { src: string; alt: string };
export type AnkiInline = { lines: JSONContent[][]; images: AnkiImageRef[]; sounds: string[] };

const BLOCK_TAGS = new Set(["div", "p", "ul", "ol", "li", "pre", "blockquote", "h1", "h2", "h3", "h4", "h5", "h6", "table", "tr", "hr"]);
const MARK_TAGS: Record<string, string> = { b: "bold", strong: "bold", i: "italic", em: "italic", u: "underline", s: "strike", strike: "strike", del: "strike", code: "code" };
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const ZERO_WIDTH_SPACE = "​";
const ANKI_MATH = /\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g;

export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity: string) => {
    if (entity[0] === "#") {
      const code = entity[1].toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

const attribute = (tag: string, name: string) => {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3];
  return value === undefined ? undefined : decodeEntities(value);
};

const sameMarks = (a?: Mark[], b?: Mark[]) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

function pushText(line: JSONContent[], text: string, marks: Mark[]) {
  if (!text) return;
  const last = line[line.length - 1];
  if (last?.type === "text" && sameMarks(last.marks, marks)) last.text += text;
  else line.push({ type: "text", text, ...(marks.length ? { marks: marks.map(mark => ({ ...mark })) } : {}) });
}

/** `\(x\)` and `\[x\]` become inline math nodes; the rest stays text. */
function pushWithMath(line: JSONContent[], text: string, marks: Mark[]) {
  const pattern = new RegExp(ANKI_MATH);
  let from = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const tex = (match[1] ?? match[2]).replace(/ /g, " ").trim();
    if (!tex) continue;
    pushText(line, text.slice(from, match.index), marks);
    line.push({ type: "inlineMath", content: [{ type: "text", text: tex }] });
    from = match.index + match[0].length;
  }
  pushText(line, text.slice(from), marks);
}

function trimLine(line: JSONContent[]) {
  const first = line[0], last = line[line.length - 1];
  // List indentation is made of non-breaking spaces so it survives.
  if (first?.type === "text" && !first.marks?.some(mark => mark.type === "code")) first.text = first.text!.replace(/^ +/, "");
  if (last?.type === "text" && !last.marks?.some(mark => mark.type === "code")) last.text = last.text!.replace(/[  ]+$/, "");
  return line.filter(node => node.type !== "text" || node.text);
}

export function htmlToLines(
  html: string,
  inlineImage?: (image: AnkiImageRef) => JSONContent | undefined,
  inlineSound?: (sources: string[]) => JSONContent[],
): AnkiInline {
  const lines: JSONContent[][] = [];
  const images: AnkiImageRef[] = [];
  const sounds: string[] = [];
  let line: JSONContent[] = [];
  const marks: Mark[] = [];
  const lists: { ordered: boolean; count: number }[] = [];
  let pre = 0;
  // A line break is only wanted when something precedes it.
  const endLine = (force = false) => {
    if (line.length || force) lines.push(trimLine(line));
    line = [];
  };
  const source = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "");
  const sound = (sources: string[]) => {
    if (!sources.length) return;
    sounds.push(...sources);
    if (inlineSound) line.push(...inlineSound(sources));
  };
  const tokens = source.match(/<audio\b[^>]*>[\s\S]*?<\/audio\s*>|<[^>]*>|[^<]+|</gi) ?? [];
  for (const token of tokens) {
    if (token[0] !== "<" || token === "<") {
      const parts = decodeEntities(token).split(/\[sound:([^\]]*)\]/gi);
      for (const [index, text] of parts.entries()) {
        if (index % 2) {
          if (text.trim()) sound([text.trim()]);
        } else if (pre) {
          text.split("\n").forEach((part, index) => {
            if (index) endLine(true);
            pushText(line, part, [...marks.filter(mark => mark.type !== "code"), { type: "code" }]);
          });
        } else pushWithMath(line, text.replace(/[\s ]+/g, " "), marks);
      }
      continue;
    }
    const closing = token[1] === "/";
    const name = /^<\/?\s*([a-z0-9]+)/i.exec(token)?.[1]?.toLowerCase();
    if (!name) continue;
    if (name === "audio" && !closing) {
      const tags = token.match(/^<audio\b[^>]*>|<source\b[^>]*>/gi) ?? [];
      sound(tags.flatMap(tag => {
        const src = attribute(tag, "src")?.trim();
        return src ? [src] : [];
      }));
      continue;
    }
    if (name === "br") { endLine(true); continue; }
    if (name === "img") {
      const src = attribute(token, "src");
      if (src) {
        const ref = { src, alt: attribute(token, "alt") ?? "" };
        if (inlineImage) {
          const image = inlineImage(ref);
          if (image) line.push(image);
        } else images.push(ref);
      }
      continue;
    }
    if (name === "pre") pre += closing ? (pre ? -1 : 0) : 1;
    if (Object.prototype.hasOwnProperty.call(MARK_TAGS, name)) {
      if (!closing) marks.push({ type: MARK_TAGS[name] });
      else { const at = marks.map(mark => mark.type).lastIndexOf(MARK_TAGS[name]); if (at >= 0) marks.splice(at, 1); }
      continue;
    }
    if (name === "a") {
      const href = closing ? undefined : attribute(token, "href");
      if (closing) { const at = marks.map(mark => mark.type).lastIndexOf("link"); if (at >= 0) marks.splice(at, 1); }
      else if (href && /^https?:\/\//i.test(href)) marks.push({ type: "link", attrs: { href } });
      continue;
    }
    if (name === "ul" || name === "ol") {
      if (closing) lists.pop(); else lists.push({ ordered: name === "ol", count: 0 });
      endLine();
      continue;
    }
    if (name === "li") {
      endLine();
      if (!closing && lists.length) {
        const list = lists[lists.length - 1];
        list.count++;
        pushText(line, `${"  ".repeat(lists.length - 1)}${list.ordered ? `${list.count}.` : "-"} `, []);
      }
      continue;
    }
    if (BLOCK_TAGS.has(name)) endLine();
    else if (name === "td" || name === "th") { if (!closing && line.length) pushText(line, "  ", marks); }
  }
  endLine();
  // Blank lines between lines are kept once; they cannot lead or trail.
  const result: JSONContent[][] = [];
  for (const entry of lines) {
    if (!entry.length && (!result.length || !result[result.length - 1].length)) continue;
    result.push(entry);
  }
  while (result.length && !result[result.length - 1].length) result.pop();
  return { lines: result, images, sounds };
}

export const hasContent = (lines: JSONContent[][]) => lines.some(line => line.some(node => node.type === "inlineMath" || node.text?.trim()));

/** Lines as one inline run, joined by hard breaks. */
export function joinLines(lines: JSONContent[][]): JSONContent[] {
  return lines.flatMap((line, index) => index ? [{ type: "hardBreak" } as JSONContent, ...line] : line);
}

/**
 * Stops text from being read as card syntax: a standalone `::`/`:::` or a
 * `{{`. Code and math are never syntax, so they are left alone.
 */
export function defuse(inline: JSONContent[], { clozes = true, separators = true }: { clozes?: boolean; separators?: boolean } = {}): JSONContent[] {
  return inline.map(node => {
    if (node.type !== "text" || node.marks?.some(mark => mark.type === "code")) return node;
    let text = node.text!;
    if (separators) text = text.replace(/(?<!\S)(:{2,3})(?!\S)/g, `$1${ZERO_WIDTH_SPACE}`);
    if (clozes) text = text.replace(/\{\{/g, `{${ZERO_WIDTH_SPACE}{`);
    return { ...node, text };
  });
}

type ConvertCloze = (answer: string, number: number, hint: string | undefined, raw: string) => string;

/** Visit text clozes without interpreting markup inside a formula. */
export function replaceAnkiClozes(html: string, convert: ConvertCloze) {
  // Keep offsets while hiding TeX from the text pattern. A text cloze can
  // still span an entire formula, including formulas promoted by the import.
  const masked = html.replace(ANKI_MATH, formula => " ".repeat(formula.length));
  const pattern = /(\{\{c(\d+)::)([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
  let end = 0;
  let text = "";
  for (const match of masked.matchAll(pattern)) {
    const [raw, prefix, number, answer, hint] = match;
    const start = match.index!;
    const answerStart = start + prefix.length;
    const hintStart = answerStart + answer.length + 2;
    const value = hint === undefined ? undefined : html.slice(hintStart, hintStart + hint.length);
    text += html.slice(end, start) + convert(html.slice(answerStart, answerStart + answer.length), Number(number),
      value, html.slice(start, start + raw.length));
    end = start + raw.length;
  }
  return text + html.slice(end);
}

function mathClozes(tex: string) {
  const open = /\{\{c(\d+)::/y;
  const blanks: { start: number; end: number; number: number; answer: string; hint?: string }[] = [];
  let groups = 0;
  for (let i = 0; i < tex.length; i++) {
    if (tex[i] === "\\") { i++; continue; }
    open.lastIndex = i;
    const prefix = open.exec(tex);
    if (!prefix) {
      if (tex[i] === "{") groups++;
      else if (tex[i] === "}" && --groups < 0) return undefined;
      continue;
    }
    const start = i;
    const answerStart = open.lastIndex;
    let split: number | undefined;
    let depth = 0;
    for (i = answerStart; i < tex.length; i++) {
      if (tex[i] === "\\") { i++; continue; }
      if (tex[i] === "{") {
        open.lastIndex = i;
        if (open.test(tex)) return undefined;
        depth++;
      } else if (tex[i] === "}") {
        if (depth) depth--;
        else if (tex[i + 1] === "}") break;
        else return undefined;
      } else if (!depth && split === undefined && tex.startsWith("::", i)) {
        split = i++;
      }
    }
    if (i >= tex.length) return undefined;
    blanks.push({ start, end: i + 2, number: Number(prefix[1]), answer: tex.slice(answerStart, split ?? i),
      hint: split === undefined ? undefined : tex.slice(split + 2, i) });
    i++;
  }
  return groups === 0 ? blanks : undefined;
}

function convertMathBlanks(tex: string, blanks: NonNullable<ReturnType<typeof mathClozes>>, convert: ConvertCloze) {
  let end = 0;
  let result = "";
  for (const blank of blanks) {
    result += tex.slice(end, blank.start) + convert(blank.answer, blank.number, blank.hint, tex.slice(blank.start, blank.end));
    end = blank.end;
  }
  return result + tex.slice(end);
}

export function filterAnkiClozes(html: string, keep: (number: number) => boolean) {
  const filter: ConvertCloze = (answer, number, _hint, raw) => keep(number) ? raw : answer;
  const formulas = html.replace(ANKI_MATH, (formula, inline: string | undefined, display: string | undefined) => {
    const tex = inline ?? display ?? "";
    const blanks = mathClozes(tex);
    return blanks?.length ? formula.slice(0, 2) + convertMathBlanks(tex, blanks, filter) + formula.slice(-2) : formula;
  });
  return replaceAnkiClozes(formulas, filter);
}

/** The editor can hide a whole inline formula, with the braces outside its node. */
export function moveMathClozes(html: string, onPartial: (number: number, hint?: string) => void, onAmbiguous: () => void) {
  return html.replace(ANKI_MATH, (formula, inline: string | undefined, display: string | undefined) => {
    const tex = inline ?? display ?? "";
    if (!/\{\{c\d+::/.test(tex)) return formula;
    const blanks = mathClozes(tex);
    if (!blanks?.length) {
      onAmbiguous();
      return formula;
    }
    const [first] = blanks;
    const wrap = (answer: string) => formula.slice(0, 2) + answer + formula.slice(-2);
    if (blanks.length === 1 && !tex.slice(0, first.start).trim() && !tex.slice(first.end).trim() && first.answer.trim()) {
      return "{{c" + first.number + "::" + wrap(first.answer) + (first.hint === undefined ? "" : "::" + first.hint) + "}}";
    }
    return wrap(convertMathBlanks(tex, blanks, (answer, number, hint) => {
      onPartial(number, hint);
      return answer;
    }));
  });
}
