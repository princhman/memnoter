import { audioInline, audioMime, backMediaAlt } from "./card-audio.ts";
import { occlusionCardId } from "./card-id.ts";
import type { StudyOptions } from "./card-state.ts";
import type { AnkiLabel } from "./anki-labels.ts";
import type { JSONContent } from "@tiptap/core";
import { replaceAnkiClozes, filterAnkiClozes, moveMathClozes, defuse, hasContent, htmlToLines, joinLines, type AnkiImageRef } from "./anki-html.ts";
import { imageMime } from "./folder-import.ts";
import { maskCards, validMasks, type Mask } from "./occlusion.ts";

// The contract with `memnoter-core`'s anki module: decks and notes as Anki
// stores them, field values being Anki's HTML.
export type AnkiModelIdentity = {
  id: number; kind: "basic" | "reversed" | "cloze" | "occlusion";
  fields: (string | null)[]; templates: (string | null)[];
};
export type AnkiCard = { deckId?: number; ord: number; mask?: string; kind: "new" | "learning" | "review" | "relearning"; suspended: boolean; buried?: boolean; flag?: number; guid?: string; sourceKey?: string; tags?: string[]; originalOrd?: number; originalModel?: AnkiModelIdentity; due?: number; intervalDays: number; ease: number; reps: number; lapses: number; reviews: { time: number; rating: number; durationMs?: number; kind?: AnkiCard["kind"]; previousIntervalDays?: number }[] };
export type CardMapping = { cardId: string; anki: AnkiCard };
export type AnkiDeck = { id: number; name: string; cardCount: number; options?: Partial<StudyOptions> };
export type AnkiContent =
  | { kind: "basic"; front: string; back: string; extra: string; reversed: boolean; typeIn?: boolean }
  | { kind: "cloze"; text: string; extra: string }
  | { kind: "occlusion"; image: string; masks: Mask[]; labels?: AnkiLabel[]; header: string; extra: string }
  | { kind: "unsupported"; notetype: string };
export type AnkiItem = { noteId: number; deckId: number; notetype: string; cards?: AnkiCard[] } & AnkiContent;
export type AnkiPackage = { decks: AnkiDeck[]; items: AnkiItem[]; media: string[]; warnings: string[]; omittedReviews?: number };

/** What a deck becomes: a module, a heading in its module, part of its parent's section, or nothing. */
export type DeckRole = "module" | "heading" | "merge" | "skip";
export type AnkiSelection = {
  roles: Record<string, DeckRole>;
  splitLargeDecks?: boolean;
  skipSourceKeys?: string[];
  /** Module names; a deck's own name by default. */
  names?: Record<string, string>;
  /** The sidebar folder of each module, by deck; none by default. */
  folders?: Record<string, string | null>;
};

export type DeckNode = {
  /** The full deck name, which identifies the deck in a selection. */
  key: string;
  name: string;
  depth: number;
  /** Cards directly in this deck, and in it and its subdecks. */
  own: number;
  total: number;
  children: DeckNode[];
};

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function deckTree(decks: AnkiDeck[]): DeckNode[] {
  const nodes = new Map<string, DeckNode>();
  const roots: DeckNode[] = [];
  const ensure = (path: string[]): DeckNode => {
    const key = path.join("::");
    let node = nodes.get(key);
    if (!node) {
      node = { key, name: path[path.length - 1], depth: path.length, own: 0, total: 0, children: [] };
      nodes.set(key, node);
      if (path.length > 1) ensure(path.slice(0, -1)).children.push(node);
      else roots.push(node);
    }
    return node;
  };
  for (const deck of decks) {
    const path = deck.name.split("::");
    ensure(path).own += deck.cardCount;
    for (let end = 1; end <= path.length; end++) ensure(path.slice(0, end)).total += deck.cardCount;
  }
  const sort = (list: DeckNode[]) => { list.sort((a, b) => natural.compare(a.name, b.name)); list.forEach(node => sort(node.children)); };
  sort(roots);
  return roots;
}

const walk = (nodes: DeckNode[]): DeckNode[] => nodes.flatMap(node => [node, ...walk(node.children)]);

/**
 * Modules sit at the level where the deck tree first branches into several
 * non-empty decks (a course folder holding several courses); a deck with cards
 * above that level is a module of its own. Everything below a module becomes
 * headings, and the deck above a module names its folder.
 */
export function defaultSelection(decks: AnkiDeck[]): AnkiSelection {
  const roots = deckTree(decks);
  const nodes = walk(roots).filter(node => node.total > 0);
  const roles: Record<string, DeckRole> = Object.fromEntries(walk(roots).map(node => [node.key, "skip"]));
  const folders = new Map<string, string | null>();
  const branching = [...new Set(nodes.map(node => node.depth))].sort((a, b) => a - b).find(depth => nodes.filter(node => node.depth === depth).length > 1);
  const level = branching ?? Math.min(...nodes.filter(node => node.own > 0).map(node => node.depth), Infinity);
  if (!Number.isFinite(level)) return { roles, folders: {} };
  const assign = (node: DeckNode, parent: DeckNode | undefined, inModule: boolean) => {
    if (node.total === 0) return;
    const module = !inModule && (node.depth === level || (node.depth < level && node.own > 0));
    if (module) { roles[node.key] = "module"; folders.set(node.key, parent?.name ?? null); }
    else if (inModule) roles[node.key] = "heading";
    for (const child of node.children) assign(child, node, inModule || module);
  };
  for (const root of roots) assign(root, undefined, false);
  return { roles, folders: Object.fromEntries(folders) };
}

export const ANKI_CARDS_PER_MODULE = 2_000;

export type PlannedModule = {
  key: string;
  name: string;
  folder: string | null;
  document: JSONContent;
  cards: number;
  histories: CardMapping[];
  studyOptions?: Partial<StudyOptions>;
  mergedStudyOptions?: boolean;
};
export type AnkiImportPlan = {
  modules: PlannedModule[];
  /** Media files the documents refer to; each is stored once. */
  images: string[];
  notes: number;
  cards: number;
  warnings: string[];
  labels: Record<string, AnkiLabel[]>;
  hasLargeDeck: boolean;
  skippedCards?: number;
  duplicateCards?: number;
  omittedReviews?: number;
  adapted?: string[];
  unusedMedia?: number;
};

export const importText = (value: string): JSONContent => ({ type: "text", text: value });
export const importParagraph = (content: JSONContent[]): JSONContent => ({ type: "paragraph", attrs: { cardId: crypto.randomUUID() }, ...(content.length ? { content } : {}) });
export const importHeading = (title: string, level: number): JSONContent => ({ type: "heading", attrs: { level: Math.min(6, level) }, content: [importText(title)] });

const text = importText, paragraph = importParagraph, heading = importHeading;

type Context = { media: Set<string>; images: Set<string>; warnings: Map<string, number>; labels: Record<string, AnkiLabel[]> };
const warn = (context: Context, message: string) => context.warnings.set(message, (context.warnings.get(message) ?? 0) + 1);

function mediaName(context: Context, src: string): string | undefined {
  const candidates = [src];
  try { candidates.push(decodeURIComponent(src)); } catch { /* keep literal */ }
  return candidates.find(name => context.media.has(name));
}

function imageNode(type: "image" | "inlineImage", fileId: string, alt = "", masks: Mask[] = []): JSONContent {
  return { type, attrs: { fileId, imageId: crypto.randomUUID(), src: null, alt, width: null, masks } };
}

function imageBlock(context: Context, name: string, masks: Mask[] = [], alt = ""): JSONContent {
  context.images.add(name);
  return imageNode("image", name, alt, masks);
}

function resolveImage(context: Context, src: string) {
  if (/^(?:https?:|data:)/i.test(src)) { warn(context, "An image from the web couldn't be imported."); return; }
  const name = mediaName(context, src);
  if (!name) { warn(context, "An image the notes refer to is missing from the package."); return; }
  if (!imageMime(name)) { warn(context, `Images in ${name.split(".").pop()?.toUpperCase()} format can't be imported.`); return; }
  return name;
}

function imagesAfter(context: Context, refs: AnkiImageRef[]): JSONContent[] {
  const blocks: JSONContent[] = [];
  for (const { src, alt } of refs) {
    const name = resolveImage(context, src);
    if (name) blocks.push(imageBlock(context, name, [], alt));
  }
  return blocks;
}

function inlineMedia(context: Context, assets: Set<string>, backOnly = false) {
  const image = ({ src, alt }: AnkiImageRef) => {
    const name = resolveImage(context, src);
    if (!name) return;
    assets.add(name);
    return imageNode("inlineImage", name, backOnly ? backMediaAlt(alt) : alt);
  };
  const audio = (sources: string[]) => {
    const names = sources.flatMap(src => {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) return [];
      const name = mediaName(context, src);
      return name ? [name] : [];
    });
    for (const name of names) {
      const mime = audioMime(name);
      if (!mime) continue;
      assets.add(name);
      return audioInline(name, name, mime, backOnly);
    }
    warn(context, names.length ? "An audio file has an unsupported format." : "An audio file the notes refer to is missing from the package.");
    return [];
  };
  return { image, audio };
}

const IMAGE_ONLY = "(image)";
const hasImage = (lines: JSONContent[][]) => lines.some(line => line.some(node => node.type === "inlineImage"));

type Blocks = { blocks: JSONContent[]; cards: number; hints?: number; owners?: { n: number; id: string }[]; keepAsNote?: boolean };

function basicBlocks(context: Context, item: Extract<AnkiItem, { kind: "basic" }>): Blocks {
  const assets = new Set<string>();
  const { image, audio } = inlineMedia(context, assets);
  const front = htmlToLines(item.front, image, audio);
  const back = htmlToLines(item.back, image, audio);
  const extra = htmlToLines(item.extra, image, audio);
  if (!item.reversed && extra.lines.length) {
    if (back.lines.length) back.lines.push([]);
    back.lines.push(...extra.lines);
  }
  const side = (lines: JSONContent[][]) => {
    if (hasContent(lines)) return joinLines(lines);
    // Released editors ignore inline images for card detection. Keep a text
    // fallback so they still recognize imported cards with image-only faces.
    if (hasImage(lines)) return joinLines([[text(IMAGE_ONLY)], ...lines]);
  };
  const question = side(front.lines), answer = side(back.lines);
  if (!question || !answer) { warn(context, "A card with an empty front or back was skipped."); return { blocks: [], cards: 0 }; }
  for (const name of assets) context.images.add(name);
  return {
    blocks: [
      paragraph([...defuse(question, { clozes: true, separators: true }), text(item.reversed ? " ::: " : " :: "), ...defuse(answer, { clozes: true, separators: false })]),
      ...(item.reversed && extra.lines.length ? [paragraph(defuse(joinLines(extra.lines)))] : []),
    ],
    cards: item.reversed ? 2 : 1,
  };
}

function clozeBlocks(context: Context, item: Extract<AnkiItem, { kind: "cloze" }>): Blocks {
  const { image, audio } = inlineMedia(context, context.images);
  const numbers: number[] = [];
  const inspectAnswer = (answer: string, n: number) => {
    const inline = htmlToLines(answer);
    const imageOnly = !hasContent(inline.lines) && inline.images.some(ref => {
      const name = mediaName(context, ref.src);
      return !!name && !!imageMime(name);
    });
    if (hasContent(inline.lines) || imageOnly || inline.sounds.some(src => {
      const name = mediaName(context, src);
      return !!name && !!audioMime(name);
    })) numbers.push(n);
    return imageOnly ? IMAGE_ONLY + answer : answer;
  };
  const hints = new Set<string>();
  const partialMath = new Set<number>();
  const keepHint = (number: number, hint?: string) => {
    if (hint?.trim()) hints.add(`<div>Blank ${number} hint: ${hint}</div>`);
  };
  let ambiguousMath = false;
  const source = moveMathClozes(item.text, (number, hint) => {
    partialMath.add(number);
    keepHint(number, hint);
  }, () => { ambiguousMath = true; });
  if (ambiguousMath) warn(context, "An ambiguous cloze in a formula was left out. The original formula stayed in the note.");
  const body = htmlToLines(replaceAnkiClozes(source, (answer, number, hint) => {
    keepHint(number, hint);
    return `{{${inspectAnswer(answer, number)}}}`;
  }), image, audio);
  for (const number of partialMath) {
    warn(context, numbers.includes(number)
      ? "Part of a formula stayed visible on a cloze card."
      : "A cloze that hid part of a formula was skipped. The formula stayed in the note.");
  }
  const back = inlineMedia(context, context.images, true);
  const extraMedia: JSONContent[] = [];
  const extra = htmlToLines([...hints].join("") + item.extra, ref => {
    const image = back.image(ref);
    if (image) extraMedia.push(image);
    return undefined;
  }, sources => {
    extraMedia.push(...back.audio(sources));
    return [];
  });
  if (!hasContent(body.lines) && !hasImage(body.lines)) { warn(context, "A card with no text was skipped."); return { blocks: [], cards: 0 }; }
  if (!numbers.length && !partialMath.size && !ambiguousMath) warn(context, "Some cloze notes have no blanks that could be read; they were imported as plain text.");
  const groups = new Map<number, string[]>();
  numbers.forEach((n, index) => groups.set(n, [...groups.get(n) ?? [], `c${index + 1}`]));
  const joined = joinLines(body.lines);
  joined.push(...extraMedia);
  const block = paragraph(joined);
  block.attrs = { ...block.attrs, clozeGroups: [...groups.values()].filter(g => g.length > 1) };
  const owners = [...groups].map(([n, ids]) => ({ n, id: ids[0] }));
  return {
    owners,
    hints: hints.size,
    keepAsNote: partialMath.size > 0 || ambiguousMath,
    blocks: [
      block,
      ...(hasContent(extra.lines) ? [paragraph(defuse(joinLines(extra.lines)))] : []),
    ],
    cards: groups.size,
  };
}

function occlusionBlocks(context: Context, item: Extract<AnkiItem, { kind: "occlusion" }>): Blocks {
  const masks = validMasks(item.masks);
  if (!context.media.has(item.image)) { warn(context, "An image with hidden regions is missing from the package."); return { blocks: [], cards: 0 }; }
  if (!imageMime(item.image) || !masks.length) { warn(context, "An image with hidden regions couldn't be imported."); return { blocks: [], cards: 0 }; }
  if (item.labels?.length) context.labels[item.image + "#" + item.noteId] = item.labels;
  const image = imageBlock(context, item.image, masks);
  if (item.labels?.length) image.attrs = { ...image.attrs, fileId: item.image + "#" + item.noteId };
  const { audio } = inlineMedia(context, context.images);
  const header = htmlToLines(item.header, undefined, audio);
  const extra = htmlToLines(item.extra, undefined, audio);
  if (hasImage(header.lines) || hasImage(extra.lines)) {
    warn(context, "Image occlusion audio from Header or Back Extra stayed in the note.");
  }
  return {
    blocks: [
      ...(hasContent(header.lines) ? [paragraph(defuse(joinLines(header.lines)))] : []),
      image,
      ...imagesAfter(context, [...header.images, ...extra.images]),
      ...(hasContent(extra.lines) ? [paragraph(defuse(joinLines(extra.lines)))] : []),
    ],
    cards: maskCards(masks).length,
  };
}

function ownValue<T>(values: Record<string, T> | undefined, key: string): T | undefined {
  return values && Object.prototype.hasOwnProperty.call(values, key) ? values[key] : undefined;
}

// Anki permits siblings (including the two directions of a Basic note) to
// live in different decks. Keep just the prompts and schedules of each deck.
function itemsByCardDeck(item: AnkiItem): AnkiItem[] {
  if (!item.cards?.length) return [item];
  if (item.kind === "unsupported") return [item];
  const decks = new Map<number, AnkiCard[]>();
  for (const card of item.cards) {
    const id = card.deckId ?? item.deckId;
    const group = decks.get(id);
    if (group) group.push(card);
    else decks.set(id, [card]);
  }
  return Array.from(decks).flatMap(([deckId, cards]): AnkiItem | AnkiItem[] => {
    const ordinals = new Set(cards.map(card => card.ord));
    if (item.kind === "basic") {
      const reverseOnly = ordinals.has(1) && !ordinals.has(0);
      if (cards.length > ordinals.size) {
        // Each source template owns its own schedule, even when several
        // templates ask in the same direction.
        return cards.map(card => ({ ...item, deckId, cards: [card], reversed: false,
          front: card.ord === 1 ? item.back : item.front, back: card.ord === 1 ? item.front : item.back }));
      }
      return { ...item, deckId, cards, reversed: ordinals.has(0) && ordinals.has(1),
        front: reverseOnly ? item.back : item.front, back: reverseOnly ? item.front : item.back };
    }
    if (item.kind === "cloze") {
      const text = filterAnkiClozes(item.text, number => ordinals.has(number - 1));
      return { ...item, deckId, cards, text };
    }
    const owners = new Set(cards.map(card => card.mask));
    return { ...item, deckId, cards, masks: owners.has(undefined) ? item.masks : item.masks.filter(mask => owners.has(mask.group ?? mask.id)) };
  });
}

export const ankiSourceKey = (card: AnkiCard): string | undefined =>
  card.sourceKey ?? (card.guid ? JSON.stringify(["anki", card.guid, card.originalOrd ?? card.ord]) : undefined);

export function ankiSourceKeys(pkg: AnkiPackage): string[] {
  return [...new Set(pkg.items.flatMap(item => (item.cards ?? []).flatMap(card => ankiSourceKey(card) ?? [])))];
}

/** Builds the module documents for the chosen decks; nothing is stored. */
export function prepareAnkiImport(pkg: AnkiPackage, selection: AnkiSelection): AnkiImportPlan {
  const roots = deckTree(pkg.decks);
  const idToKey = new Map(pkg.decks.map(deck => [deck.id, deck.name]));
  const optionsByKey = new Map(pkg.decks.map(deck => [deck.name, deck.options]));
  const skip = new Set(selection.skipSourceKeys);
  let duplicateCards = 0;
  const unimported = pkg.items.flatMap(item => {
    if (!item.cards?.length || !skip.size) return [item];
    const cards = item.cards.filter(card => !skip.has(ankiSourceKey(card) ?? ""));
    duplicateCards += item.cards.length - cards.length;
    return cards.length ? [{ ...item, cards }] : [];
  });
  const itemsByDeck = new Map<string, AnkiItem[]>();
  for (const item of unimported.flatMap(itemsByCardDeck)) {
    const key = idToKey.get(item.deckId);
    if (key === undefined) continue;
    const items = itemsByDeck.get(key);
    if (items) items.push(item);
    else itemsByDeck.set(key, [item]);
  }
  const context: Context = { media: new Set(pkg.media), images: new Set(), warnings: new Map(), labels: {} };
  const role = (node: DeckNode): DeckRole => ownValue(selection.roles, node.key) ?? "skip";
  const notesMade = new Set<number>();
  let cards = 0, typed = 0, buried = 0, hints = 0;
  function makeItem(item: AnkiItem) {
    if (item.kind === "unsupported") return undefined;
    const histories: CardMapping[] = [];
    const made = item.kind === "basic" ? basicBlocks(context, item) : item.kind === "cloze" ? clozeBlocks(context, item) : occlusionBlocks(context, item);
    if (made.cards || made.keepAsNote) notesMade.add(item.noteId);
    hints += made.hints ?? 0;
    if (item.kind === "basic" && item.typeIn) typed += made.cards;
    for (const anki of item.cards ?? []) {
      let cardId: string | undefined;
      if (item.kind === "basic" && made.cards) cardId = made.blocks[0].attrs?.cardId + (item.reversed && anki.ord === 1 ? ":reverse" : "");
      if (item.kind === "cloze" && "owners" in made) {
        const owner = made.owners?.find(o => o.n === anki.ord + 1);
        if (owner) cardId = made.blocks[0].attrs?.cardId + ":" + owner.id;
      }
      if (item.kind === "occlusion") {
        const image = made.blocks.find(b => b.type === "image");
        const group = maskCards(validMasks(item.masks)).find(g => g.members.some(m => m.id === anki.mask));
        if (image && group) cardId = occlusionCardId(image.attrs?.imageId, group.owner.id);
      }
      if (cardId) {
        histories.push({ cardId, anki });
        if (anki.buried) buried++;
      }
    }
    return { ...made, histories };
  }

  const modules: PlannedModule[] = [];
  let hasLargeDeck = false;
  for (const node of walk(roots)) {
    if (role(node) !== "module") continue;
    const chunks: { blocks: JSONContent[]; cards: number; histories: CardMapping[] }[] = [];
    let chunk = { blocks: [] as JSONContent[], cards: 0, histories: [] as CardMapping[] };
    chunks.push(chunk);
    let count = 0;
    let keepAsNote = false;
    const moduleOptions = optionsByKey.get(node.key);
    let subdeckSettings = false;

    function section(sectionNode: DeckNode, headings: JSONContent[]) {
      const sectionOptions = optionsByKey.get(sectionNode.key);
      if (sectionNode !== node && sectionNode.own && sectionOptions && JSON.stringify(sectionOptions) !== JSON.stringify(moduleOptions)) subdeckSettings = true;
      for (const item of itemsByDeck.get(sectionNode.key) ?? []) {
        const made = makeItem(item);
        if (!made) continue;
        keepAsNote ||= !!made.keepAsNote;
        count += made.cards;
        if (selection.splitLargeDecks !== false && chunk.cards && chunk.cards + made.cards > ANKI_CARDS_PER_MODULE) {
          while (headings.includes(chunk.blocks[chunk.blocks.length - 1])) chunk.blocks.pop();
          chunk = { blocks: [...headings], cards: 0, histories: [] };
          chunks.push(chunk);
        }
        chunk.blocks.push(...made.blocks);
        chunk.histories.push(...made.histories);
        chunk.cards += made.cards;
      }
      for (const child of sectionNode.children) {
        if (role(child) === "heading") {
          const title = heading(child.name, headings.length + 1);
          chunk.blocks.push(title);
          section(child, [...headings, title]);
        } else if (role(child) === "merge") {
          section(child, headings);
        }
      }
    }

    section(node, []);
    if (!count && !keepAsNote) {
      if (!skip.size) warn(context, `${node.name} has no cards that could be imported, so it was left out.`);
      continue;
    }
    cards += count;
    hasLargeDeck ||= count > ANKI_CARDS_PER_MODULE;
    chunks.forEach((built, index) => {
      // Anki deck paths are arbitrary strings. Escape the part separator for
      // chunked keys and reserve it in module keys that contain it already.
      const deckKey = node.key.replace(/\0/g, "\0\0");
      const key = chunks.length === 1 ? deckKey : `${deckKey}\0${index + 1}`;
      const name = chunks.length === 1 ? node.name : `${node.name} (Part ${index + 1})`;
      const folder = ownValue(selection.folders, key);
      modules.push({
        key,
        name: ownValue(selection.names, key)?.trim() || name,
        folder: (folder === undefined ? ownValue(selection.folders, deckKey) : folder)?.trim() || null,
        document: { type: "doc", content: built.blocks },
        cards: built.cards,
        histories: built.histories,
        studyOptions: moduleOptions,
        mergedStudyOptions: subdeckSettings,
      });
    });
  }
  const adapted = [
    ...(typed ? [`${typed} type-in ${typed === 1 ? "card became a basic card" : "cards became basic cards"}. To keep typing answers, turn on Type the answer in Settings.`] : []),
    ...(buried ? [`${buried} ${buried === 1 ? "card’s temporary burial was cleared." : "cards’ temporary burials were cleared."}`] : []),
    ...(hints ? [`${hints} cloze ${hints === 1 ? "hint was kept" : "hints were kept"} beneath the cards.`] : []),
  ];
  const warnings = [
    ...pkg.warnings,
    ...[...context.warnings].map(([message, count]) => count > 1 ? `${message} (${count})` : message),
  ];
  const mappedCards = modules.reduce((sum, module) => sum + module.histories.length, 0);
  const packageCards = pkg.decks.reduce((sum, deck) => sum + deck.cardCount, 0);
  const skippedCards = Math.max(0, packageCards - duplicateCards - mappedCards);
  return { modules, images: [...context.images], notes: notesMade.size, cards, warnings, labels: context.labels,
    hasLargeDeck, duplicateCards, skippedCards, omittedReviews: pkg.omittedReviews, adapted,
    unusedMedia: pkg.media.filter(name => !context.images.has(name)).length };
}
