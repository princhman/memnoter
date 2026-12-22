import type { JSONContent } from "@tiptap/core";
import MarkdownIt from "markdown-it";
import { ANKI_CARDS_PER_MODULE, importHeading, importParagraph, importText, type AnkiImportPlan, type CardMapping, type PlannedModule } from "./anki-import.ts";
import { defuse, hasContent, htmlToLines, joinLines } from "./anki-html.ts";

const separators = new Map(Object.entries({
  tab: "\t", comma: ",", semicolon: ";", pipe: "|", colon: ":", space: " ",
}));
export type ColumnRole = "question" | "answer" | "tags" | "ignore";
export type PreviewCard = { question: string; answer: string; tags?: string[] };
export type TextPreview = { plan: AnkiImportPlan; cards: PreviewCard[] };

export type CardTable = {
  rows: string[][];
  labels: string[];
  mapping: ColumnRole[];
  deck: number;
  defaultDeck?: string;
  defaultTags: string[];
  metadataColumns: number[];
  html: boolean;
  header: boolean;
  memnoterCsv: boolean;
};

export function readDelimited(text: string, separator: string, limit = Infinity): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let atStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (atStart && ch === '"') {
      quoted = true;
      atStart = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (row.length || field.trim()) rows.push([...row, field]);
      if (rows.length >= limit) return rows;
      row = [];
      field = "";
      atStart = true;
    } else if (text.startsWith(separator, i)) {
      row.push(field);
      field = "";
      atStart = true;
      i += separator.length - 1;
    } else {
      field += ch;
      atStart = false;
    }
  }
  if (quoted) throw new Error("A quoted field is missing its closing quote.");
  if (row.length || field.trim()) rows.push([...row, field]);
  return rows;
}

function detectSeparator(source: string, name: string) {
  const usual = ["\t", ",", ";", "|", " - ", " : ", ":"];
  const preferred = name.toLowerCase().endsWith(".csv") ? "," : "\t";
  let best = preferred, score = 0;
  for (const separator of [preferred, ...usual.filter(s => s !== preferred)]) {
    let rows: string[][];
    try { rows = readDelimited(source, separator, 24); } catch { continue; }
    const widths = new Map<number, number>();
    for (const row of rows) if (row.length > 1) widths.set(row.length, (widths.get(row.length) ?? 0) + 1);
    for (const [width, frequency] of widths) {
      const candidate = 100 * frequency / rows.length + Math.min(width, 8);
      if (candidate > score) { score = candidate; best = separator; }
    }
  }
  return best;
}

const roles = new Map<string, ColumnRole>(Object.entries({
  front: "question", question: "question", term: "question", prompt: "question",
  back: "answer", answer: "answer", definition: "answer", response: "answer", tags: "tags", tag: "tags",
} as Record<string, ColumnRole>));

export function parseCardTable(source: string, fileName = ""): CardTable {
  let body = source.replace(/^\uFEFF/, "");
  const headers = new Map<string, string>();
  for (;;) {
    const header = /^#(separator|html|tags column|deck column|deck|notetype column|notetype|guid column|columns|tags)[ \t]*:[ \t]*([^\r\n]*)(?:\r\n|\r|\n|$)/i.exec(body);
    if (!header) break;
    headers.set(header[1].toLowerCase(), header[2].trim());
    body = body.slice(header[0].length);
  }
  const specified = headers.get("separator");
  const separator = specified ? separators.get(specified.toLowerCase()) ?? specified : detectSeparator(body, fileName);
  const rows = readDelimited(body, separator);
  const memnoterCsv = !headers.size && separator === "," &&
    rows[0]?.join(",") === "question,answer,module,section,tags,state,due,interval,memnoter escaped fields v1";
  if (memnoterCsv) {
    for (const row of rows.slice(1)) {
      const escaped = Number(row[8]);
      if (!Number.isInteger(escaped) || escaped < 0 || escaped > 255) continue;
      for (let column = 0; column < 8; column++) {
        if ((escaped & (1 << column)) && row[column]?.startsWith("'")) row[column] = row[column].slice(1);
      }
    }
  }
  const column = (key: string) => Number(headers.get(key) ?? 0) - 1;
  const tag = column("tags column"), deck = column("deck column");
  const metadataColumns = [deck, column("notetype column"), column("guid column")];
  if (memnoterCsv) metadataColumns.push(8);
  const excluded = new Set([tag, ...metadataColumns]);
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const labels = (headers.get("columns") ? readDelimited(headers.get("columns")!, separator)[0] : undefined) ?? [];
  const inferred = rows[0]?.map(label => roles.get(label.trim().toLowerCase()) ?? "ignore") ?? [];
  const header = !headers.size && inferred.includes("question") && inferred.includes("answer");
  const data = Array.from({ length: width }, (_, index) => index).filter(index => !excluded.has(index));
  const mapping = Array.from({ length: width }, (_, index): ColumnRole => {
    if (index === tag) return "tags";
    if (header) return inferred[index] ?? "ignore";
    if (index === data[0]) return "question";
    if (index === data[1]) return "answer";
    return "ignore";
  });
  return {
    rows, labels: header ? rows[0] : labels, mapping, deck, defaultDeck: headers.get("deck"), header, memnoterCsv,
    defaultTags: parseTags(headers.get("tags") ?? ""), metadataColumns,
    html: /^(true|yes|1)$/i.test(headers.get("html") ?? ""),
  };
}

const plainLines = (content: string) => content.trim().split(/\r\n|\n|\r/).map(line => line ? [importText(line)] : []);
const format = (content: JSONContent[]) => content.map(node => node.type === "hardBreak" ? "\n" : node.text ?? node.content?.map(child => child.text).join("") ?? "").join("");
const parseTags = (text: string) => [...new Set(text.trim().split(/[\s,;]+/).filter(Boolean))];
const markdown = new MarkdownIt({ html: false });

function basic(front: JSONContent[], back: JSONContent[], reverse = false) {
  return importParagraph([...defuse(front), importText(reverse ? " ::: " : " :: "), ...defuse(back, { separators: false, clozes: true })]);
}

function mapping(block: JSONContent, tags: string[], source: string, ord = 0): CardMapping {
  return { cardId: block.attrs!.cardId + (ord === 1 ? ":reverse" : ""), anki: {
    kind: "new", ord, suspended: false, intervalDays: 0, ease: 0, reps: 0, lapses: 0, reviews: [],
    tags, sourceKey: source,
  } };
}

function moduleName(fileName: string, fallback: string) {
  return fileName.replace(/\.[^.]+$/, "").trim() || fallback;
}

function buildPlan(modules: PlannedModule[], skippedCards: number, warnings: string[], adapted: string[] = []): AnkiImportPlan {
  const cards = modules.reduce((total, module) => total + module.cards, 0);
  return { modules, cards, notes: cards, images: [], labels: {}, warnings, adapted, skippedCards, hasLargeDeck: false };
}

export function planCardTable(
  table: CardTable, roles: ColumnRole[], header: boolean, fileName: string, runId: string, existing = new Set<string>(),
): TextPreview {
  const groups = new Map<string, { name: string; folder: string | null; rows: { block: JSONContent; history: CardMapping }[] }>();
  const cards: PreviewCard[] = [];
  const question = roles.indexOf("question"), answer = roles.indexOf("answer");
  const tagsColumns = roles.flatMap((role, index) => role === "tags" ? [index] : []);
  if (question < 0 || answer < 0) return { cards, plan: buildPlan([], 0, []) };
  let skipped = 0, media = 0, duplicateCards = 0, ignored = 0;
  const ignoredColumns = roles.flatMap((role, index) => role === "ignore" && !table.metadataColumns.includes(index) ? [index] : []);
  const lines = (value: string) => {
    if (table.memnoterCsv) return value.split("\n").map(line => line ? [importText(line)] : []);
    if (!table.html) return plainLines(value);
    const parsed = htmlToLines(value, () => { media++; return undefined; }, () => { media++; return []; });
    return parsed.lines;
  };
  for (let index = header ? 1 : 0; index < table.rows.length; index++) {
    const row = table.rows[index];
    const key = JSON.stringify(["text", runId, index]);
    if (existing.has(key)) { duplicateCards++; continue; }
    const front = lines(row[question] ?? ""), back = lines(row[answer] ?? "");
    if (!hasContent(front) || !hasContent(back)) { skipped++; continue; }
    const path = (row[table.deck]?.trim() || table.defaultDeck || moduleName(fileName, "Imported cards")).split("::").filter(Boolean);
    const name = path[path.length - 1] ?? "Imported cards";
    const folder = path.slice(0, -1).join(" / ") || null;
    const deckKey = JSON.stringify(path);
    let group = groups.get(deckKey);
    if (!group) { group = { name, folder, rows: [] }; groups.set(deckKey, group); }
    const tags = [...new Set([...table.defaultTags, ...tagsColumns.flatMap(column => parseTags(row[column] ?? ""))])];
    ignored += ignoredColumns.filter(column => row[column]?.trim()).length;
    const prompt = joinLines(front), reply = joinLines(back);
    const block = basic(prompt, reply);
    group.rows.push({ block, history: mapping(block, tags, key) });
    if (cards.length < 4) cards.push({ question: format(prompt), answer: format(reply), tags });
  }
  const modules: PlannedModule[] = [];
  const names = new Set<string>();
  for (const [key, group] of groups) {
    for (let from = 0; from < group.rows.length; from += ANKI_CARDS_PER_MODULE) {
      const part = group.rows.slice(from, from + ANKI_CARDS_PER_MODULE);
      const base = group.rows.length > ANKI_CARDS_PER_MODULE
        ? `${group.name} (Part ${1 + from / ANKI_CARDS_PER_MODULE})` : group.name;
      let name = base;
      for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`;
      names.add(name);
      modules.push({ key: JSON.stringify([key, from]), name, folder: group.folder,
        document: { type: "doc", content: part.map(row => row.block) }, histories: part.map(row => row.history), cards: part.length });
    }
  }
  const warnings = [
    ...(media ? [`${media} media references were left out. Import an Anki package to include attachments.`] : []),
    ...(ignored ? [`${ignored} ${ignored === 1 ? "cell in an ignored column was" : "cells in ignored columns were"} left out.`] : []),
  ];
  return { cards, plan: { ...buildPlan(modules, skipped, warnings), duplicateCards } };
}

const remDelimiter = /(?<![\\:<>=;])(?:;;<|;<>|::|:>|:<|;;|;<|<>|<<|>>|==)(?![:<>=;])/;
const remSpecial = /\s(?:[>:;]<*[-=]|>{3}|<{3}|<>=|:>>|:<<|;;>|;<<|[><:;]{1,3}(?:1\.|A\)))\s*(?:$|\S)/;

export function planRemNote(source: string, fileName: string, runId: string): TextPreview {
  const content: JSONContent[] = [];
  const previews: PreviewCard[] = [];
  const histories: CardMapping[] = [];
  const stack = [content];
  let cards = 0, unsupported = 0, hints = 0, media = 0;
  const inlines = (value: string) => joinLines(htmlToLines(markdown.renderInline(value), ({ src, alt }) => {
    media++;
    return importText(alt ? `${alt} (${src})` : src);
  }).lines);
  const tokens = markdown.parse(source.replace(/^\uFEFF/, ""), {});
  let headingLevel = 0;
  for (const token of tokens) {
    const blocks = stack[stack.length - 1]!;
    if (token.type === "heading_open") headingLevel = Number(token.tag.slice(1));
    else if (token.type === "heading_close") headingLevel = 0;
    else if (token.type === "bullet_list_open" || token.type === "ordered_list_open" || token.type === "list_item_open" || token.type === "blockquote_open") {
      const nested: JSONContent[] = [];
      const type = { bullet_list_open: "bulletList", ordered_list_open: "orderedList", list_item_open: "listItem", blockquote_open: "blockquote" }[token.type];
      blocks.push({ type, ...(token.type === "ordered_list_open" ? { attrs: { start: Number(token.attrGet("start") ?? 1) } } : {}), content: nested });
      stack.push(nested);
    } else if (token.type === "bullet_list_close" || token.type === "ordered_list_close" || token.type === "list_item_close" || token.type === "blockquote_close") {
      stack.pop();
    } else if (token.type === "fence" || token.type === "code_block") {
      blocks.push({ type: "codeBlock", ...(token.content ? { content: [importText(token.content)] } : {}) });
    } else if (token.type === "hr") blocks.push({ type: "horizontalRule" });
    else if (token.type === "inline") {
      const value = token.content;
      if (headingLevel) {
        if (value.trim()) blocks.push({ ...importHeading(value, headingLevel), content: defuse(inlines(value)) });
        continue;
      }
      const clozes = [...value.matchAll(/(?<!\\)\{\{([^{}]+)\}\}(?:\{\(\{([^{}]+)\}\)\})?/g)];
      const delimiter = !remSpecial.test(value) ? remDelimiter.exec(value) : null;
      const key = JSON.stringify(["remnote", runId, token.map?.[0] ?? histories.length, histories.length]);
      if (clozes.length) {
        const body = value.replace(/\}\}\{\(\{([^{}]+)\}\)\}/g, "}}");
        const block = importParagraph(inlines(body));
        blocks.push(block);
        const notes = clozes.flatMap(match => match[2] ? [match[2]] : []);
        if (notes.length) {
          blocks.push(importParagraph(defuse(inlines(`Hints: ${notes.join(", ")}`))));
          hints += notes.length;
        }
        for (const [index, match] of clozes.entries()) {
          const entry = mapping(block, [], `${key}:${index}`);
          entry.cardId += `:c${index + 1}`;
          histories.push(entry);
          if (previews.length < 4) previews.push({ question: format(inlines(body.replace(match[0].split("{({")[0], "[…]").replace(/\{\{([^{}]+)\}\}/g, "$1"))), answer: format(inlines(match[1])) });
        }
        cards += clozes.length;
      } else if (delimiter && value.slice(0, delimiter.index).trim() && value.slice(delimiter.index + delimiter[0].length).trim()) {
        const left = inlines(value.slice(0, delimiter.index).trim()), right = inlines(value.slice(delimiter.index + delimiter[0].length).trim());
        const reverse = ["<<", ":<", ";<"].includes(delimiter[0]);
        const both = ["<>", "::", ";;<", ";<>"].includes(delimiter[0]);
        const [front, back] = reverse ? [right, left] : [left, right];
        const block = basic(front, back, both);
        blocks.push(block);
        histories.push(mapping(block, [], `${key}:0`));
        if (both) histories.push(mapping(block, [], `${key}:1`, 1));
        cards += both ? 2 : 1;
        if (previews.length < 4) previews.push({ question: format(front), answer: format(back) });
        if (both && previews.length < 4) previews.push({ question: format(back), answer: format(front) });
      } else {
        if (remSpecial.test(value) || delimiter) unsupported++;
        blocks.push(importParagraph(defuse(inlines(value))));
      }
    }
  }
  const warnings = [
    ...(unsupported ? [`${unsupported} flashcard lines with unsupported syntax or an empty side were kept as notes.`] : []),
    ...(media ? [`${media} image references were kept as text.`] : []),
  ];
  const adapted = hints ? [`${hints} cloze hints were kept beneath their cards.`] : [];
  const modules: PlannedModule[] = content.length ? [{ key: "remnote", name: moduleName(fileName, "RemNote"), folder: null,
    document: { type: "doc", content }, histories, cards }] : [];
  return { cards: previews, plan: buildPlan(modules, unsupported, warnings, adapted) };
}
