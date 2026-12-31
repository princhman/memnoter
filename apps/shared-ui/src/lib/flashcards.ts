import { enterGroupAnswer, insertGroupCard, makeGroupCard, removeGroupCard, type GroupKind } from "./group-card-commands";
import { action } from "./shortcuts.ts";
import { isImageNode } from "./cards.ts";
import { clozeCardId, parseCardId } from "./card-id.ts";
import { Fragment, Slice } from "@tiptap/pm/model";
import { renewImageIdentity } from "./occlusion.ts";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { AddMarkStep, AddNodeMarkStep, AttrStep, Mapping, RemoveMarkStep, RemoveNodeMarkStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { renderKatex } from "./inline-math.ts";
import { cardGroupsOf, groupOpener, isCardBlock, cardIdsOf, changedRanges, clozeIdsOf, clozeNotesOf, localClozeIds, parseBlock, planCardIds, validatedClozeIds, validatedClozeGroups, validatedClozeNote, validatedClozeContext, type ClozeId, type ClozeNote, type Range, type Segment } from "./cards.ts";
import { carryClozeContext, carryContextBlocks, renameContextBlock } from "./cloze-context.ts";
import { assignPastedClozes, clozeClipboard, clozeCutKey, clozePasteKey, renewClipboardClozeBlock, type WithCardTransfers } from "./cloze-clipboard.ts";
import { CardState, formatInterval } from "./fsrs.ts";
import { CARD_FLAGS } from "./card-flags.ts";
import type { CardStateEdit } from "./card-state";

import { sectionFocusBackground } from "./section-focus.ts";

const flashcardIdsKey = new PluginKey<boolean>("flashcardIds");

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    flashcards: {
      insertGroupCard: (kind: GroupKind) => ReturnType;
      makeGroupCard: (kind: GroupKind) => ReturnType;
      removeGroupCard: (kind: GroupKind) => ReturnType;
      // Go from a group card's question to its answer.
      enterGroupAnswer: () => ReturnType;
      // Wrap the selection in {{…}}, making it a cloze card.
      makeCloze: () => ReturnType;
      joinClozes: () => ReturnType;
      // Make the selected blocks one cloze note, whose cards share its text.
      makeClozeNote: () => ReturnType;
      // Return a cloze note's blocks to cards of their own.
      splitClozeNote: (noteId: string) => ReturnType;
      // Remove the braces of the cloze holding the selection, keeping its text.
      removeCloze: () => ReturnType;
      // Ask which other blocks a cloze card shows in review: the card's, or the
      // one at the selection. Only where the editor offers it.
      editClozeContext: (cardId?: string) => ReturnType;
      // Show when the note's cards are due and were last reviewed, as of `now`.
      // With `edit`, the dots also suspend and flag cards.
      setCardSchedules: (schedules: CardSchedule[], now: number, edit?: EditCards) => ReturnType;
      // Give these blocks fresh card ids, e.g. when another note owns them.
      renewCardIds: (blockIds: string[]) => ReturnType;
    };
  }
}

export type CardSchedule = {
  id: string;
  dueAt: number;
  createdAt: number;
  lastReviewAt: number | null;
  state: number;
  suspended?: boolean;
  flag?: number;
};

export type EditCards = (cardIds: string[], edits: CardStateEdit[]) => void;
export type Schedules = { byId: Map<string, CardSchedule>; now: number; edit?: EditCards };

type DotEntry = { id?: string; answer: string | null; parts?: Segment[] | null; schedule: CardSchedule | undefined };

// A suspended card is never due.
export function hasDueCard(entries: DotEntry[], now: number) {
  return entries.some(({ schedule }) => schedule && !schedule.suspended && schedule.dueAt <= now);
}

// What a dot shows of its cards, so it is redrawn when that changes.
function dotKey(entries: DotEntry[], now: number) {
  return JSON.stringify([hasDueCard(entries, now), entries.map(({ answer, schedule }) =>
    [answer, schedule?.id ?? null, schedule?.state ?? null, schedule?.dueAt ?? null, schedule?.lastReviewAt ?? null, !!schedule?.suspended, schedule?.flag ?? 0])]);
}

// The schedules the note's card dots show, as of their last fetch.
export function cardSchedulesOf(state: EditorState): Schedules | undefined {
  return decorationsKey.getState(state)?.schedules;
}

// The time those schedules are as of. A dot outlives later fetches that leave
// its cards alone, so its popup reads the time when it opens.
function schedulesNow(view: EditorView, schedules: Schedules) {
  return () => cardSchedulesOf(view.state)?.now ?? schedules.now;
}

// Whether every dot would look the same with a newer fetch.
function sameDots(old: Schedules, next: Schedules) {
  if (old.edit !== next.edit || old.byId.size !== next.byId.size) return false;
  for (const [id, card] of next.byId) {
    const before = old.byId.get(id);
    if (!before || (before.dueAt <= old.now) !== (card.dueAt <= next.now)) return false;
    if (before !== card && JSON.stringify(before) !== JSON.stringify(card)) return false;
  }
  return true;
}

type DecorationsState = {
  set: DecorationSet;
  schedules: Schedules;
  notes: ClozeNote[];
  groups: ReturnType<typeof cardGroupsOf>;
  hoveredGroup: string | null;
};
const groupHoverKey = new PluginKey<string | null>("groupCardHover");

const decorationsKey = new PluginKey<DecorationsState>(
  "flashcardDecorations",
);

// An answer's text, with its formulas rendered as they are in the note.
function answerNode(segment: Segment): globalThis.Node {
  if (segment.type === "text") return document.createTextNode(segment.text);
  if (segment.type === "image") return document.createTextNode(segment.alt || "(image)");
  if (segment.type === "math") {
    const formula = document.createElement("span");
    renderKatex(formula, segment.tex);
    return formula;
  }
  const group = document.createElement("span");
  if (segment.type !== "break" && segment.type !== "blank") {
    group.append(...segment.children.map(answerNode));
  }
  return group;
}

// Lucide's flag, circle-pause and circle-play, for popups built without React.
const ICONS = {
  flag: '<path d="M4 22V4a1 1 0 0 1 .4-.8A6 6 0 0 1 8 2c3 0 5 2 7.333 2q2 0 3.067-.8A1 1 0 0 1 20 4v10a1 1 0 0 1-.4.8A6 6 0 0 1 16 16c-3 0-5-2-8-2a6 6 0 0 0-4 1.528"/>',
  suspend: '<circle cx="12" cy="12" r="10"/><line x1="10" x2="10" y1="15" y2="9"/><line x1="14" x2="14" y1="15" y2="9"/>',
  unsuspend: '<path d="M9 9.003a1 1 0 0 1 1.517-.859l4.997 2.997a1 1 0 0 1 0 1.718l-4.997 2.997A1 1 0 0 1 9 14.996z"/><circle cx="12" cy="12" r="10"/>',
};

function popupButton(className: string, label: string, icon: keyof typeof ICONS, run: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[icon]}</svg>`;
  if (label) button.append(label);
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", run);
  return button;
}

// Suspend or unsuspend one card, and flag it from a row of colours.
function cardControls(card: CardSchedule, edit: EditCards, reposition: () => void) {
  const flag = card.flag ?? 0;
  const controls = document.createElement("span");
  controls.className = "card-info-controls";
  const suspend = popupButton("card-info-control", card.suspended ? "Unsuspend" : "Suspend",
    card.suspended ? "unsuspend" : "suspend", () => edit([card.id], [{ field: "suspended", value: !card.suspended }]));
  const flags = document.createElement("span");
  flags.className = "card-info-flags";
  flags.setAttribute("role", "group");
  flags.setAttribute("aria-label", "Flag colour");
  flags.hidden = true;
  const toggle = popupButton("card-info-control", flag ? `${CARD_FLAGS[flag].name} flag` : "Flag", "flag", () => {
    flags.hidden = !flags.hidden;
    toggle.setAttribute("aria-expanded", String(!flags.hidden));
    reposition();
  });
  toggle.setAttribute("aria-expanded", "false");
  if (flag) {
    toggle.querySelector("svg")!.classList.add("card-flag", "fill-current");
    toggle.querySelector("svg")!.dataset.flag = String(flag);
  }
  for (const { flag: colour, name } of CARD_FLAGS.slice(1)) {
    // The colour set again takes the flag off.
    const swatch = popupButton("card-info-swatch", "", "flag",
      () => edit([card.id], [{ field: "flag", value: flag === colour ? 0 : colour }]));
    swatch.setAttribute("aria-label", `${name} flag`);
    swatch.setAttribute("aria-pressed", String(flag === colour));
    swatch.querySelector("svg")!.classList.add("card-flag", "fill-current");
    swatch.querySelector("svg")!.dataset.flag = String(colour);
    flags.append(swatch);
  }
  controls.append(suspend, toggle);
  return [controls, flags];
}

// Widgets are built without the editor, so the extension leaves the way to
// open the context editor in its plugin state.
function contextEditor(view: EditorView) {
  return view.editable ? contextKey.getState(view.state) : undefined;
}
const contextKey = new PluginKey<((cardId: string) => void) | undefined>("clozeContextEditor");

// A small margin dot with each card's schedule shown on hover, and an
// optional action at the foot of its popup.
export function cardInfo(
  entries: DotEntry[],
  due: boolean,
  now: () => number,
  action: { label: string; run: () => void } | null,
  edit?: EditCards,
  context?: (cardId: string) => void,
) {
  const info = document.createElement("span");
  info.className = "card-info";
  info.contentEditable = "false";
  info.tabIndex = 0;
  info.setAttribute("role", "group");
  info.setAttribute("aria-label", "Card details");
  if (due) info.dataset.due = "";
  // A block may contain several cards; its dot follows the next one due.
  const saved = entries.flatMap(({ schedule }) => schedule ? [schedule] : []);
  const next = saved.filter(card => !card.suspended)
    .reduce<CardSchedule | undefined>((first, card) => !first || card.dueAt < first.dueAt ? card : first, undefined);
  const stateName = (state: number) => state === CardState.New ? "New" : state === CardState.Learning ? "Learning" : state === CardState.Relearning ? "Relearning" : "Review";
  // Suspended once every card of the dot is.
  const suspended = saved.length > 0 && !next;
  info.dataset.state = suspended ? "suspended" : next ? stateName(next.state).toLowerCase() : "unsaved";
  if (suspended) info.setAttribute("aria-label", "Card details, suspended");

  const showDetails = () => {
    info.removeEventListener("pointerenter", showDetails);
    info.removeEventListener("focusin", showDetails);
    const popup = document.createElement("span");
    popup.className = "card-info-popup";
    const reposition = () => {
      // The native host positions its own top-layer popup.
      if (popup.offsetParent !== info) return;
      const pane = info.closest(".app-scroll-container")?.getBoundingClientRect();
      const top = Math.max(0, pane?.top ?? 0) + 8;
      const bottom = Math.min(window.innerHeight, pane?.bottom ?? window.innerHeight) - 8;
      const left = Math.max(0, pane?.left ?? 0) + 8;
      const right = Math.min(window.innerWidth, pane?.right ?? window.innerWidth) - 8;
      popup.style.maxHeight = `${Math.max(0, bottom - top)}px`;
      popup.style.maxWidth = `${Math.max(0, right - left)}px`;
      popup.style.overflowY = "auto";
      const anchor = info.getBoundingClientRect();
      const size = popup.getBoundingClientRect();
      // Keep the hovered part reachable while the colours expand near an edge.
      popup.style.top = `${Math.max(top, Math.min(anchor.bottom, bottom - size.height)) - anchor.top}px`;
      popup.style.left = `${Math.max(left, Math.min(anchor.left, right - size.width)) - anchor.left}px`;
    };
    const contextual = !!context && entries.some(({ id }) => id && parseCardId(id).kind === "cloze");
    const interactive = !!action || contextual || !!edit && saved.length > 0;
    popup.setAttribute("role", interactive ? "dialog" : "tooltip");
    if (interactive) popup.setAttribute("aria-label", "Card details");
    const times: (() => void)[] = [];
    const update = () => { for (const time of times) time(); reposition(); };
    for (const { id, answer, parts, schedule } of entries) {
      const row = document.createElement("span");
      row.className = "card-info-row";
      const heading = document.createElement("span");
      heading.className = "card-info-heading";
      if (answer) {
        const name = document.createElement("span");
        name.className = "card-info-answer";
        if (parts) name.append(...parts.map(answerNode));
        else name.textContent = answer;
        name.title = answer;
        heading.append(name);
      }
      if (!schedule || schedule.suspended || schedule.state !== 0) {
        const badge = document.createElement("span");
        badge.className = "card-info-state";
        const label = !schedule ? "Unsaved" : schedule.suspended ? "Suspended" : stateName(schedule.state);
        badge.dataset.state = label.toLowerCase();
        badge.textContent = label;
        heading.append(badge);
      }
      if (heading.childElementCount) row.append(heading);
      const dueText = document.createElement("span");
      dueText.className = "card-info-due";
      times.push(() => {
        dueText.textContent = !schedule ? "Not saved yet" : schedule.suspended ? "Not in reviews" : schedule.dueAt <= now()
          ? "Due now" : `Due in ${formatInterval(schedule.dueAt - now())}`;
      });
      row.append(dueText);
      if (schedule) {
        const reviewed = document.createElement("span");
        reviewed.className = "card-info-reviewed";
        times.push(() => {
          reviewed.textContent = schedule.lastReviewAt === null ? "Never reviewed"
            : `Last reviewed ${formatInterval(now() - schedule.lastReviewAt)} ago`;
        });
        row.append(reviewed);
        if (edit) row.append(...cardControls(schedule, edit, reposition));
      }
      if (context && id && parseCardId(id).kind === "cloze") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "card-info-join";
        button.textContent = "Edit context";
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => context(id));
        row.append(button);
      }
      popup.append(row);
    }
    if (action) {
      const join = document.createElement("button");
      join.type = "button";
      join.className = "card-info-join";
      join.textContent = action.label;
      join.addEventListener("mousedown", (event) => event.preventDefault());
      join.addEventListener("click", action.run);
      const footer = document.createElement("span");
      footer.className = "card-info-footer";
      footer.append(join);
      popup.append(footer);
    }
    info.append(popup);
    info.addEventListener("pointerenter", update);
    info.addEventListener("focusin", update);
    update();
  };
  info.addEventListener("pointerenter", showDetails);
  info.addEventListener("focusin", showDetails);
  return info;
}

// Card syntax stays real, editable text: decorations only restyle it.
// A faint `::` reads as an arrow until the caret enters its block. Cloze
// braces always take no room; their answer text stays highlighted and underlined.
// In a cloze note, the note's first card block shows the dot for all of its
// cards, and the others show none.
type NotePlace = { id: string; cards: ReturnType<typeof cardIdsOf> | null };

function blockDecorations(node: Node, pos: number, schedules: Schedules, place?: NotePlace): Decoration[] {
  const syntax = parseBlock(node);
  const entries = (place ? place.cards ?? [] : cardIdsOf(node)).map(({ id, answer, parts }) => ({
    id,
    answer,
    parts,
    schedule: schedules.byId.get(id),
  }));
  // A formula that is a cloze is marked like one. Its source hides while it
  // is not edited, so its dot sits just before the block instead.
  if (node.type.spec.code) {
    if (!syntax.cards.length && !place?.cards?.length) return [];
    const decorations = [Decoration.node(pos, pos + node.nodeSize, { class: "cloze-math-block" })];
    if (entries.length) {
      const due = hasDueCard(entries, schedules.now);
      const key = dotKey(entries, schedules.now);
      decorations.push(Decoration.widget(pos, (view) => {
        const anchor = document.createElement("div");
        anchor.className = "math-card-info";
        anchor.contentEditable = "false";
        anchor.append(cardInfo(entries, due, schedulesNow(view, schedules), place ? {
          label: "Split note", run: () => view.dispatch(splitNote(view.state.tr, place.id)),
        } : null, schedules.edit, contextEditor(view)));
        return anchor;
      }, { side: 1, leading: true, ignoreSelection: true, stopEvent: () => true, key: `math-info:${place?.id ?? ""}:${key}` }));
    }
    return decorations;
  }
  const start = pos + 1;
  const decorations: Decoration[] = [];
  if (entries.length > 0) {
    const due = hasDueCard(entries, schedules.now);
    const key = dotKey(entries, schedules.now);
    decorations.push(
      Decoration.widget(start, (view, getPos) => cardInfo(entries, due, schedulesNow(view, schedules),
        place ? { label: "Split note", run: () => {
          view.dispatch(splitNote(view.state.tr, place.id));
        } } : syntax.clozes.length > 1 && entries.length > 1 ? { label: "Join into one card", run: () => {
          // Resolve the widget's current position: edits above it can move it.
          const position = getPos();
          if (position === undefined) return;
          const $pos = view.state.doc.resolve(position);
          const groups = joinedClozeGroups($pos.parent, 0, $pos.parent.content.size);
          if (groups) view.dispatch(view.state.tr.setNodeAttribute($pos.before(), "clozeGroups", groups));
        } } : null, schedules.edit, contextEditor(view)), {
        side: -1,
        ignoreSelection: true,
        stopEvent: () => true,
        key: `card-info:${place?.id ?? ""}:${key}`,
      }),
    );
  }
  if (syntax.cards.length > 0 || place?.cards) {
    decorations.push(
      Decoration.node(pos, pos + node.nodeSize, {
        class: "card-block",
        "data-card-kind": syntax.cards[0]?.kind ?? "cloze",
      }),
    );
  }
  if (syntax.separator) {
    decorations.push(
      Decoration.inline(start + syntax.separator.from, start + syntax.separator.to, {
        class: syntax.separator.to - syntax.separator.from === 3 ? "card-sep card-sep-both" : "card-sep",
      }, { syntax: true }),
    );
  }
  for (const { open, inner, close } of syntax.clozes) {
    decorations.push(
      Decoration.inline(start + open.from, start + open.to, { class: "cloze-brace" }, { syntax: true }),
      Decoration.inline(start + inner.from, start + inner.to, { class: "cloze-text" }),
      Decoration.inline(start + close.from, start + close.to, { class: "cloze-brace" }, { syntax: true }),
    );
    // Inline decorations reach the hidden source of non-leaf math nodes.
    // Decorate the node too so its rendered widget can share the highlight.
    node.forEach((child, offset) => {
      const end = offset + child.nodeSize;
      if (child.type.name === "inlineMath" && offset >= inner.from && end <= inner.to) {
        decorations.push(Decoration.node(start + offset, start + end, { class: "cloze-math" }));
      }
    });
  }
  return decorations;
}

// Each card block of a cloze note, with the cards its first one lists. A
// foldable block that is a note lists them on a dot of its own instead.
function notePlaces(doc: Node, notes: ClozeNote[]) {
  const places = new Map<number, NotePlace>();
  const blocks = new Map<string, NotePlace>();
  for (const note of notes) {
    const owner: NotePlace = { id: note.id, cards: [] };
    let ownerPos: number | null = null;
    let formulaPos: number | null = null;
    doc.nodesBetween(note.from, note.to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (!isCardBlock(node)) return false;
      owner.cards!.push(...cardIdsOf(node));
      places.set(pos, { id: note.id, cards: null });
      // The first text block shows the dot; a note of only formulas uses its first.
      if (node.type.spec.code) formulaPos ??= pos;
      else ownerPos ??= pos;
      return false;
    });
    const at = ownerPos ?? formulaPos;
    if (note.block) blocks.set(note.id, owner);
    else if (at !== null) places.set(at, owner);
  }
  return { places, blocks };
}

// Each foldable block with a cloze: the dot of one that is a note, outside it
// by its title, or else an action at its top right to make it one.
function foldableDecorations(doc: Node, notes: ClozeNote[], blocks: Map<string, NotePlace>, schedules: Schedules) {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) return false;
    if (node.type.name !== "details") return true;
    const title = pos + 2;
    const note = notes.find((candidate) => candidate.block && candidate.from === pos);
    const place = note && blocks.get(note.id);
    if (place) {
      const entries = place.cards!.map(({ id, answer, parts }) => ({ id, answer, parts, schedule: schedules.byId.get(id) }));
      const due = hasDueCard(entries, schedules.now);
      const key = dotKey(entries, schedules.now);
      decorations.push(Decoration.widget(title, (view) => {
        const info = cardInfo(entries, due, schedulesNow(view, schedules), {
          label: "Split note", run: () => view.dispatch(splitNote(view.state.tr, place.id)),
        }, schedules.edit, contextEditor(view));
        info.classList.add("cloze-note-dot");
        return info;
      }, { side: -1, ignoreSelection: true, stopEvent: () => true, key: `note-dot:${place.id}:${key}` }));
      return false;
    }
    let cloze = false;
    node.descendants((child) => {
      if (cloze) return false;
      if (!child.isTextblock) return true;
      cloze = isCardBlock(child) && parseBlock(child).cards.some((card) => card.kind === "cloze");
      return false;
    });
    if (cloze) {
      decorations.push(Decoration.widget(title, (view, getPos) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "cloze-note-make";
        button.contentEditable = "false";
        button.textContent = "Make one note";
        button.title = "Show this whole block on each of its cloze cards";
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => {
          const position = getPos();
          if (position === undefined) return;
          // The widget sits at the start of the title, inside the block.
          const block = position - 2;
          if (view.state.doc.nodeAt(block)?.type.name !== "details") return;
          view.dispatch(view.state.tr.setNodeAttribute(block, "clozeNote", crypto.randomUUID()));
        });
        return button;
      }, { side: -1, ignoreSelection: true, stopEvent: () => true, key: "note-make" }));
    }
    return true;
  });
  return decorations;
}

function splitNote(tr: Transaction, noteId: string) {
  tr.doc.descendants((node, pos) => {
    if (node.attrs.clozeNote === noteId) tr.setNodeAttribute(pos, "clozeNote", null);
    return !node.isTextblock;
  });
  return tr;
}

// Shared by the selected-cloze action and the block's dot menu.
function joinedClozeGroups(node: Node, from: number, to: number) {
  const entries = clozeIdsOf(node).filter((entry) => entry.from >= 0 && entry.from < to && entry.to > from);
  const groups = validatedClozeGroups(node.attrs.clozeGroups);
  const owners = new Set(entries.map(({ id }) => groups.find((group) => group.includes(id))?.[0] ?? id));
  if (owners.size < 2) return null;
  const members = [...new Set(entries.flatMap(({ id }) => groups.find((group) => group.includes(id)) ?? [id]))];
  return [...groups.filter((group) => !group.some((id) => members.includes(id))), members];
}


// The math block holding the selection, whose whole formula can be a cloze.
function mathBlockAt(state: EditorState) {
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || $from.parent.type.name !== "mathBlock") return null;
  return { node: $from.parent, pos: $from.before() };
}

// The card of the cloze or formula holding the selection.
function selectedClozeCard(state: EditorState) {
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || !isCardBlock($from.parent)) return null;
  const blockId = $from.parent.attrs.cardId;
  if (typeof blockId !== "string") return null;
  const syntax = parseBlock($from.parent);
  let local: string | undefined;
  if ($from.parent.type.spec.code) {
    local = syntax.cards.length ? "math" : undefined;
  } else {
    const at = syntax.clozes.findIndex(({ open, close }) => open.from <= $from.parentOffset && $to.parentOffset <= close.to);
    if (at >= 0) local = localClozeIds($from.parent, [at])[0];
  }
  if (!local) return null;
  // Joined clozes are one card, stored under its first member.
  const group = validatedClozeGroups($from.parent.attrs.clozeGroups).find((members) => members.includes(local));
  return clozeCardId(blockId, group?.[0] ?? local);
}

// The cloze around the selection, braces included, as document positions.
export function clozeAt(state: EditorState) {
  const { $from, $to } = state.selection;
  if (!$from.sameParent($to) || !isCardBlock($from.parent)) return null;
  const start = $from.start();
  const cloze = parseBlock($from.parent).clozes.find(
    ({ open, close }) => start + open.from <= $from.pos && $to.pos <= start + close.to,
  );
  return cloze && {
    open: { from: start + cloze.open.from, to: start + cloze.open.to },
    close: { from: start + cloze.close.from, to: start + cloze.close.to },
  };
}

function collectBlocks(doc: Node, from: number, to: number) {
  const blocks: { node: Node; pos: number }[] = [];
  doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (node, pos) => {
    if (!node.isTextblock) return true;
    if (isCardBlock(node)) blocks.push({ node, pos });
    return false;
  });
  return blocks;
}

// Expand at boundaries to include the two sides of joins and splits, and
// deduplicate blocks when several steps touched the same paragraph.
function collectChangedBlocks(doc: Node, ranges: Range[]) {
  const blocks = new Map<number, { node: Node; pos: number }>();
  for (const { from, to } of ranges) {
    for (const block of collectBlocks(doc, from, to)) blocks.set(block.pos, block);
  }
  return [...blocks.values()];
}

// A backward join keeps the first block's attributes. Recover the identity of
// the merged card from a surviving character before assigning any new ids.
function carryMergedCardIds(
  tr: Transaction, oldDoc: Node, mapping: Mapping, oldBlocks: ReturnType<typeof collectBlocks>,
) {
  const ids = new Set(collectBlocks(tr.doc, 0, tr.doc.content.size).map(({ node }) => node.attrs.cardId));
  for (const { node, pos } of oldBlocks) {
    const id = node.attrs.cardId;
    if (!id || ids.has(id) || parseBlock(node).cards.length === 0) continue;
    const mapped = mapping.mapResult(pos + 2);
    if (mapped.deletedAcross) continue;
    const $pos = tr.doc.resolve(mapped.pos);
    if (!$pos.depth || !isCardBlock($pos.parent)) continue;
    if ($pos.parent.attrs.cardId) {
      const oldDestination = oldDoc.resolve(mapping.invert().map($pos.before() + 1, -1)).parent;
      if (isCardBlock(oldDestination) && parseBlock(oldDestination).cards.length > 0) continue;
    }
    if (parseBlock($pos.parent).cards.length === 0) continue;
    ids.delete($pos.parent.attrs.cardId);
    tr.setNodeAttribute($pos.before(), "cardId", id);
    ids.add(id);
  }
}

function repairClozeIds(
  tr: Transaction, mapping: Mapping, oldBlocks: ReturnType<typeof collectBlocks>, ranges: Range[],
  removed?: ReadonlyMap<string, ReadonlySet<string>>,
) {
  const previous = new Map(oldBlocks
    .filter(({ node }) => node.attrs.cardId)
    .map((block) => [block.node.attrs.cardId, block]));
  for (const { node, pos } of collectChangedBlocks(tr.doc, ranges)) {
    if (!node.attrs.cardId) continue;
    const syntax = parseBlock(node);
    const old = previous.get(node.attrs.cardId);
    const oldSyntax = old ? parseBlock(old.node) : null;
    const cut = removed?.get(node.attrs.cardId);
    const oldIds = old ? clozeIdsOf(old.node, oldSyntax!).filter(entry => !cut?.has(entry.id)) : [];
    const next: (ClozeId | undefined)[] = syntax.clozes.map(() => undefined);
    const used = new Set<string>();
    const claim = (index: number, id: string) => {
      if (next[index] || used.has(id)) return;
      const inner = syntax.clozes[index].inner;
      next[index] = { ...inner, id, answer: node.cut(inner.from, inner.to).textContent };
      used.add(id);
    };
    // Explicitly restored metadata (undo, paste, remote updates) is already
    // relative to the new block. A copy/renewal has a new block id prefix.
    if (!old || JSON.stringify(node.attrs.clozeIds) !== JSON.stringify(old.node.attrs.clozeIds)) {
      for (const entry of clozeIdsOf(node, syntax)) {
        if (cut?.has(entry.id)) continue;
        const index = syntax.clozes.findIndex(({ inner }) => inner.from === entry.from && inner.to === entry.to);
        if (index !== -1) claim(index, entry.id);
      }
    }
    if (old && oldSyntax) {
      // Anchor inside both brace pairs: inserting at a cloze boundary moves
      // it, editing the answer keeps it, and deleting the cloze removes it.
      oldSyntax.clozes.forEach((cloze) => {
        const from = mapping.mapResult(old.pos + 2 + cloze.open.from, 1);
        const to = mapping.mapResult(old.pos + cloze.close.to, -1);
        if (from.deletedAcross || to.deletedAcross) return;
        const target = syntax.clozes.findIndex((current) =>
          pos + 2 + current.open.from === from.pos && pos + current.close.to === to.pos);
        const entry = oldIds.find((entry) => entry.from >= 0 &&
          entry.from === cloze.inner.from && entry.to === cloze.inner.to);
        if (target !== -1 && entry) claim(target, entry.id);
      });
      // Cut/paste and whole-block replacements lose their mapped positions.
      // Match remaining answers only after surviving anchors have claimed ids,
      // so prepending a duplicate cannot steal an existing cloze's history.
      syntax.clozes.forEach(({ inner }, index) => {
        if (next[index]) return;
        const answer = node.cut(inner.from, inner.to).textContent;
        const match = oldIds.find((entry) => !used.has(entry.id) && entry.answer === answer);
        if (match) claim(index, match.id);
      });
    }
    syntax.clozes.forEach((_, index) => {
      // Only the initial assignment uses cN. Later additions never reuse a
      // deleted id, including after all clozes have been removed and saved.
      const initial = !cut && !oldIds.length && validatedClozeIds(node.attrs.clozeIds) === null && validatedClozeIds(old?.node.attrs.clozeIds) === null;
      claim(index, initial ? `c${index + 1}` : `c${crypto.randomUUID()}`);
    });
    // Newly retired active entries precede older retirees. Keep a bounded
    // window for cut/paste and temporarily incomplete braces.
    const retired = oldIds.filter(({ id }) => !used.has(id)).slice(0, 20)
      .map((entry) => ({ ...entry, from: -1, to: -1 }));
    // A partial cut of a joined card leaves its schedule with the clozes
    // still in the source. The first surviving member takes over its id.
    if (cut) {
      const groups = validatedClozeGroups(node.attrs.clozeGroups).flatMap(group => {
        const remaining = group.filter(id => !cut.has(id));
        const heir = next.find(entry => entry?.id === remaining[0]);
        if (heir && cut.has(group[0])) {
          heir.id = group[0];
          remaining[0] = group[0];
        }
        return remaining.length > 1 ? [remaining] : [];
      });
      if (node.attrs.clozeGroups) tr.setNodeAttribute(pos, "clozeGroups", groups.length ? groups : null);
    }
    const identities = [...next, ...retired];
    if (!identities.length && node.attrs.clozeIds == null) continue;
    if (JSON.stringify(identities) !== JSON.stringify(node.attrs.clozeIds)) {
      tr.setNodeAttribute(pos, "clozeIds", identities);
    }
  }
}

function buildDecorations(doc: Node, schedules: Schedules): DecorationsState {
  const notes = clozeNotesOf(doc);
  const { places, blocks } = notePlaces(doc, notes);
  const groups = cardGroupsOf(doc);
  const groupDecorations: Decoration[] = [];
  const hint = (at: number, text: string, cls = "card-group-hint") => Decoration.widget(at, () => {
    const span = document.createElement("span"); span.className = cls; span.textContent = text; span.contentEditable = "false"; return span;
  }, { side: 1, key: `${cls}:${text}` });
  for (const group of groups) {
    groupDecorations.push(Decoration.inline(group.marker.from, group.marker.to, { class: "card-group-opener" }));
    groupDecorations.push(Decoration.node(group.from, group.from + group.node.nodeSize, { class: "card-group-question" }));
    if (!group.node.textContent.slice(0, group.marker.from - group.from - 1).trim()) groupDecorations.push(hint(group.from + 1, "Question", "card-group-placeholder"));
    // The line the answer goes on says so while nothing is written there.
    let answerAt = -1;
    if (group.closer !== null && group.answers.length === 1 && !group.answers[0].node.textContent) {
      const { node, pos } = group.answers[0];
      if (node.isTextblock) answerAt = pos + 1;
      else node.descendants((child, offset) => { if (answerAt < 0 && child.isTextblock) answerAt = pos + 2 + offset; return answerAt < 0; });
    }
    if (answerAt >= 0) groupDecorations.push(hint(answerAt, group.kind === "list" ? "First item" : "Answer", "card-group-placeholder"));
    // Beside the marker, only what that placeholder does not already say.
    if (!group.valid && (answerAt < 0 || group.hint === "Add a question")) groupDecorations.push(hint(group.marker.to, group.hint));
    if (group.closer !== null) {
      groupDecorations.push(Decoration.node(group.closer, group.to, { class: "card-group-closer" }));
      groupDecorations.push(Decoration.inline(group.closer + 1, group.to - 1, { class: "card-group-end-marker" }));
    }
    if (!group.valid) continue;
    for (const { node, pos } of group.answers) groupDecorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "card-group-answer" }));
    // Inline spans follow wrapped lines and math, using the same treatment as
    // cloze answers only while this group's regular scheduling dot is hovered.
    for (const { node, pos } of group.answers) {
      const decorate = (block: Node, at: number) => {
        if (!block.isTextblock) return true;
        if (block.type.name === "mathBlock") {
          groupDecorations.push(Decoration.node(at, at + block.nodeSize, { class: "card-group-answer-formula" }));
        } else if (block.content.size) {
          groupDecorations.push(Decoration.inline(at + 1, at + block.nodeSize - 1, { class: "card-group-answer-text" }));
          block.forEach((child, offset) => {
            if (child.type.name === "inlineMath") groupDecorations.push(Decoration.node(at + 1 + offset, at + 1 + offset + child.nodeSize, { class: "card-group-answer-math" }));
          });
        }
        return false;
      };
      if (node.isTextblock) decorate(node, pos);
      else node.descendants((child, offset) => decorate(child, pos + 1 + offset));
    }
    if (group.node.attrs.cardId) {
      const schedule = schedules.byId.get(group.node.attrs.cardId);
      groupDecorations.push(Decoration.node(group.from, group.from + group.node.nodeSize, { class: "card-block" }));
      groupDecorations.push(Decoration.widget(group.from + 1, (view, getPos) => {
        const description = group.kind === "list" ? "List card: Reveals one by one" : "Block card: Reveals together";
        const info = cardInfo([{ answer: description, schedule }], hasDueCard([{ answer: description, schedule }], schedules.now), schedulesNow(view, schedules), null, schedules.edit);
        info.setAttribute("aria-label", `${description}. Card details`);
        // Pointer interaction must not move the editor's caret into the group.
        // Keyboard focus still exposes the same details and answer underline.
        info.addEventListener("mousedown", event => event.preventDefault());
        const hover = () => {
          const at = getPos();
          if (at === undefined || view.isDestroyed) return;
          const id = view.state.doc.resolve(at).parent.attrs.cardId;
          const shown = info.matches(":hover") || info.contains(document.activeElement);
          view.dispatch(view.state.tr.setMeta(groupHoverKey, shown ? id : null).setMeta("addToHistory", false));
        };
        info.addEventListener("mouseenter", hover);
        info.addEventListener("mouseleave", hover);
        info.addEventListener("focusin", hover);
        info.addEventListener("focusout", () => queueMicrotask(hover));
        return info;
      }, { side: -1, ignoreSelection: true, stopEvent: () => true, key: `group-dot:${group.node.attrs.cardId}:${dotKey([{ answer: null, schedule }], schedules.now)}` }));
    }
  }
  const set = DecorationSet.create(doc, [
    ...groupDecorations,
    ...collectBlocks(doc, 0, doc.content.size).flatMap(({ node, pos }) =>
      groups.some(g => pos >= g.from && pos < g.to) ? [] : blockDecorations(node, pos, schedules, places.get(pos))),
    ...foldableDecorations(doc, notes, blocks, schedules),
  ]);
  return { set, schedules, notes, groups, hoveredGroup: null };
}

// The note-wide dot and line follow edits anywhere in a note, so those redraw
// everything; edits elsewhere only redraw their own blocks.
function touchesNotes(tr: Transaction, before: ClozeNote[], after: ClozeNote[], ranges: Range[]) {
  if (before.map(({ id }) => id).join() !== after.map(({ id }) => id).join()) return true;
  const spans = [
    ...after,
    ...before.map(({ from, to }) => ({ from: tr.mapping.map(from, -1), to: tr.mapping.map(to, 1) })),
  ];
  if (ranges.some((range) => spans.some((span) => range.from <= span.to && range.to >= span.from))) return true;
  // A foldable block offers to become a note once it holds a cloze, including
  // one just wrapped around existing blocks.
  const size = tr.doc.content.size;
  return ranges.some(({ from, to }) => {
    const $pos = tr.doc.resolve(Math.min(from, size));
    for (let depth = $pos.depth; depth > 0; depth--) if ($pos.node(depth).type.name === "details") return true;
    let foldable = false;
    tr.doc.nodesBetween(Math.min(from, size), Math.min(Math.max(from, to), size), (node) => {
      if (node.type.name === "details") foldable = true;
      return !foldable && !node.isTextblock;
    });
    return foldable;
  });
}

// The ranges a transaction changed, including steps that keep every position:
// assigning card or cloze ids, and adding or removing marks. Returns null for
// any other such step, whose reach is unknown.
function editedRanges(tr: Transaction): Range[] | null {
  const ranges = changedRanges(tr.mapping.maps);
  for (let index = 0; index < tr.steps.length; index++) {
    const step = tr.steps[index];
    if (changedRanges([step.getMap()]).length) continue;
    const later = tr.mapping.slice(index + 1);
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      const from = later.map(step.from, -1);
      ranges.push({ from, to: Math.max(from, later.map(step.to, 1)) });
    } else if (step instanceof AttrStep || step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep) {
      const { pos, deleted } = later.mapResult(step.pos, 1);
      // A later step that removed the node reports its own range. Collecting
      // blocks widens a range by one, so its inside reaches only this node.
      const node = deleted ? null : tr.doc.nodeAt(pos);
      if (node) ranges.push({ from: pos + 1, to: Math.max(pos + 1, pos + node.nodeSize - 1) });
    } else {
      return null;
    }
  }
  return ranges;
}

// The textblock holding the caret shows its `::` and braces as typed.
function activeBlock(state: EditorState, set: DecorationSet) {
  const { $head } = state.selection;
  if (!$head.parent.isTextblock || $head.depth === 0) return null;
  const group = cardGroupsOf(state.doc).find(g => $head.pos >= g.from && $head.pos < g.to);
  if (group) return Decoration.node(group.from, group.from + group.node.nodeSize, { class: "card-block-active card-group-active" });
  const from = $head.before();
  const to = from + $head.parent.nodeSize;
  const hasSyntax = set.find(from, to, (spec) => spec.syntax === true).length > 0;
  return hasSyntax ? Decoration.node(from, to, { class: "card-block-active" }) : null;
}

export const Flashcards = Extension.create<{ withCardTransfers?: WithCardTransfers; onEditContext?: (editor: Editor, cardId: string) => void }>({
  name: "flashcards",

  addGlobalAttributes() {
    return [
      {
        // A math block's id is for a whole-formula cloze.
        types: ["paragraph", "heading", "mathBlock"],
        attributes: {
          // Active ranges and retired answers retain cloze review identities
          // through edits and cut/paste, persisted with the Yjs document.
          clozeIds: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => {
              try { return validatedClozeIds(JSON.parse(element.getAttribute("data-cloze-ids") ?? "null")); }
              catch { return null; }
            },
            renderHTML: (attributes) => {
              const ids = validatedClozeIds(attributes.clozeIds);
              // Empty arrays preserve initialization without copying deleted answers.
              return ids === null ? {} : {
                "data-cloze-ids": JSON.stringify(ids.filter(({ from, to }) => from >= 0 && to >= from)),
              };
            },
          },
          clozeGroups: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => {
              try { return validatedClozeGroups(JSON.parse(element.getAttribute("data-cloze-groups") ?? "null")); }
              catch { return null; }
            },
            renderHTML: (attributes) => {
              const groups = validatedClozeGroups(attributes.clozeGroups);
              return groups.length ? { "data-cloze-groups": JSON.stringify(groups) } : {};
            },
          },
          // Other blocks each cloze also shows in review.
          clozeContext: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => {
              try { return validatedClozeContext(JSON.parse(element.getAttribute("data-cloze-context") ?? "null")); }
              catch { return null; }
            },
            renderHTML: (attributes) => {
              const context = validatedClozeContext(attributes.clozeContext);
              return context ? { "data-cloze-context": JSON.stringify(context) } : {};
            },
          },
          cardGroup: {
            default: null, keepOnSplit: false,
            parseHTML: element => element.getAttribute("data-card-group"),
            renderHTML: attrs => attrs.cardGroup ? { "data-card-group": attrs.cardGroup } : {},
          },
          // Stable block identity, including outside card syntax.
          cardId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => element.getAttribute("data-card-id"),
            renderHTML: (attributes) =>
              attributes.cardId ? { "data-card-id": attributes.cardId } : {},
          },
        },
      },
      {
        // Context blocks such as a derivation can belong to a note too, and
        // a foldable block can be one as a whole.
        types: ["paragraph", "mathBlock", "details"],
        attributes: {
          clozeNote: {
            default: null,
            keepOnSplit: false,
            parseHTML: (element) => validatedClozeNote(element.getAttribute("data-cloze-note")),
            renderHTML: (attributes) => {
              const id = validatedClozeNote(attributes.clozeNote);
              return id ? { "data-cloze-note": id } : {};
            },
          },
        },
      },
      {
        types: ["mathBlock"],
        attributes: {
          // The whole formula is one cloze card.
          cloze: {
            default: false,
            parseHTML: (element) => element.hasAttribute("data-cloze"),
            renderHTML: (attributes) => attributes.cloze === true ? { "data-cloze": "" } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      insertGroupCard, makeGroupCard, removeGroupCard, enterGroupAnswer,
      joinClozes:
        () =>
        ({ state, tr, dispatch }) => {
          const { $from, $to, empty } = state.selection;
          if (empty || !$from.sameParent($to) || !isCardBlock($from.parent)) return false;
          const node = $from.parent;
          const groups = joinedClozeGroups(node, $from.parentOffset, $to.parentOffset);
          if (!groups) return false;
          if (dispatch) tr.setNodeAttribute($from.before(), "clozeGroups", groups);
          return true;
        },
      makeClozeNote:
        () =>
        ({ state, tr, dispatch }) => {
          const { from, to, $from, $to, empty } = state.selection;
          if (empty || $from.sameParent($to)) return false;
          const blocks: number[] = [];
          const notes = new Set<string>();
          let heading = false;
          let cloze = false;
          state.doc.nodesBetween(from, to, (node, pos) => {
            if (!node.isTextblock) return true;
            if (node.type.name === "heading") heading = true;
            if (!("clozeNote" in node.attrs)) return false;
            blocks.push(pos);
            const id = validatedClozeNote(node.attrs.clozeNote);
            if (id) notes.add(id);
            if (isCardBlock(node) && parseBlock(node).cards.some((card) => card.kind === "cloze")) cloze = true;
            return false;
          });
          // A note never spans a heading, and holds at least one cloze.
          if (heading || blocks.length < 2) return false;
          // Selecting inside a note's span joins that note, member or not.
          const existing = clozeNotesOf(state.doc);
          for (const note of existing) if (note.from < to && note.to > from) notes.add(note.id);
          if (!cloze && !existing.some((note) => notes.has(note.id))) return false;
          const id = notes.size === 1 ? [...notes][0] : crypto.randomUUID();
          if (notes.size === 1 && blocks.every((pos) => state.doc.nodeAt(pos)!.attrs.clozeNote === id)) return false;
          if (dispatch) {
            state.doc.descendants((node, pos) => {
              if (!node.isTextblock) return true;
              if (notes.has(node.attrs.clozeNote) || blocks.includes(pos)) tr.setNodeAttribute(pos, "clozeNote", id);
              return false;
            });
          }
          return true;
        },
      splitClozeNote:
        (noteId) =>
        ({ tr, dispatch }) => {
          if (dispatch) splitNote(tr, noteId);
          return true;
        },
      makeCloze:
        () =>
        ({ state, tr, dispatch }) => {
          const { selection } = state;
          const { $from, $to } = selection;
          const math = mathBlockAt(state);
          if (math) {
            if (math.node.attrs.cloze === true || !math.node.textContent.trim()) return false;
            if (dispatch) {
              tr.setNodeAttribute(math.pos, "cloze", true);
              if (typeof math.node.attrs.cardId !== "string") tr.setNodeAttribute(math.pos, "cardId", crypto.randomUUID());
            }
            return true;
          }
          if (
            selection.empty ||
            !$from.sameParent($to) ||
            !isCardBlock($from.parent) ||
            clozeAt(state)
          ) {
            return false;
          }
          // Leave surrounding spaces outside the braces.
          let from = selection.from;
          let to = selection.to;
          const isSpace = (pos: number) =>
            state.doc.nodeAt(pos)?.isText && /\s/.test(state.doc.textBetween(pos, pos + 1));
          while (from < to && isSpace(from)) from++;
          while (to > from && isSpace(to - 1)) to--;
          if (from === to) return false;

          if (dispatch) {
            tr.insert(to, state.schema.text("}}"));
            tr.insert(from, state.schema.text("{{"));
            tr.setSelection(TextSelection.create(tr.doc, from + 2, to + 2));
          }
          return true;
        },
      removeCloze:
        () =>
        ({ state, tr, dispatch }) => {
          const math = mathBlockAt(state);
          if (math) {
            if (math.node.attrs.cloze !== true) return false;
            if (dispatch) tr.setNodeAttribute(math.pos, "cloze", false);
            return true;
          }
          const cloze = clozeAt(state);
          if (!cloze) return false;
          if (dispatch) {
            tr.delete(cloze.close.from, cloze.close.to);
            tr.delete(cloze.open.from, cloze.open.to);
            tr.setSelection(
              TextSelection.create(tr.doc, cloze.open.from, cloze.close.from - 2),
            );
          }
          return true;
        },
      editClozeContext:
        (cardId) =>
        ({ state, editor, dispatch }) => {
          const open = this.options.onEditContext;
          if (!open || !editor.isEditable) return false;
          const target = cardId ?? selectedClozeCard(state);
          if (!target) return false;
          if (dispatch) open(editor, target);
          return true;
        },
      setCardSchedules:
        (schedules, now, edit) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            const byId = new Map(schedules.map((schedule) => [schedule.id, schedule]));
            tr.setMeta(decorationsKey, { byId, now, edit } satisfies Schedules);
            tr.setMeta("addToHistory", false);
          }
          return true;
        },
      renewCardIds:
        (blockIds) =>
        ({ state, tr, dispatch }) => {
          const ids = new Set(blockIds);
          const targets: number[] = [];
          state.doc.descendants((node, pos) => {
            if (isImageNode(node) && ids.has(node.attrs.imageId)) targets.push(pos);
            if (!node.isTextblock) return true;
            if (ids.has(node.attrs.cardId)) targets.push(pos);
            return true;
          });
          if (targets.length === 0) return false;
          if (dispatch) {
            for (const pos of targets) {
              const node = tr.doc.nodeAt(pos)!;
              if (isImageNode(node)) tr.setNodeMarkup(pos, undefined, renewImageIdentity(node.attrs, () => crypto.randomUUID()));
              else {
                const id = crypto.randomUUID();
                tr.setNodeAttribute(pos, "cardId", id);
                // Clozes that show this block follow it to its new id.
                renameContextBlock(tr, node.attrs.cardId, id);
              }
            }
            tr.setMeta(sectionFocusBackground, true);
          }
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      Enter: () => this.editor.commands.enterGroupAnswer(),
      [action("card.cloze").keys]: () => this.editor.can().removeCloze()
        ? this.editor.commands.removeCloze()
        : this.editor.commands.makeCloze(),
    };
  },

  addProseMirrorPlugins() {
    const clipboard = clozeClipboard(this.options?.withCardTransfers);
    const open = this.options?.onEditContext;
    const onEditContext = open && ((cardId: string) => void open(this.editor, cardId));
    return [
      new Plugin({ key: contextKey, state: { init: () => onEditContext, apply: (_, value) => value } }),
      // Ids appear with the first complete card in a block, and copies made
      // by paste or a split are renumbered. Outside syntax, ids stay, so a
      // card that is retyped or restored by undo keeps its history.
      new Plugin<boolean>({
        key: flashcardIdsKey,
        // Whether ids were added while Yjs rendered, which it does not save.
        state: {
          init: () => false,
          apply: (tr, value) => tr.getMeta(flashcardIdsKey) ?? value,
        },
        view: (view) => {
          let scheduled = false;
          // Any later update makes Yjs save the document, ids included.
          const writeBack = () => {
            if (scheduled || !flashcardIdsKey.getState(view.state)) return;
            scheduled = true;
            queueMicrotask(() => {
              scheduled = false;
              if (view.isDestroyed) return;
              view.dispatch(
                view.state.tr
                  .setMeta(flashcardIdsKey, false)
                  .setMeta("addToHistory", false),
              );
            });
          };
          // Yjs may already have rendered while the view was being created.
          writeBack();
          return { update: writeBack };
        },
        appendTransaction(transactions, oldState, state) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          const ranges = changedRanges(transactions.flatMap((tr) => tr.mapping.maps));
          if (ranges.length === 0) return null;
          const tr = state.tr;
          const mapping = new Mapping(transactions.flatMap((transaction) => transaction.mapping.maps));
          const inverse = mapping.invert();
          const oldRanges = ranges.map(({ from, to }) => ({
            from: inverse.map(from, -1), to: inverse.map(to, 1),
          }));
          const oldBlocks = collectChangedBlocks(oldState.doc, oldRanges);
          carryMergedCardIds(tr, oldState.doc, mapping, oldBlocks);
          carryContextBlocks(tr, oldState.doc, mapping, oldBlocks);
          // Persist the compatibility sentinel before this document is saved.
          tr.doc.forEach((node, pos) => {
            const opener = groupOpener(node);
            if (opener && node.attrs.cardGroup !== opener.kind) tr.setNodeAttribute(pos, "cardGroup", opener.kind);
          });
          const plan = planCardIds(tr.doc, ranges, () => crypto.randomUUID());
          const images: { pos: number; attrs: Record<string, unknown>; touched: boolean }[] = [];
          tr.doc.descendants((node, pos) => {
            if (isImageNode(node)) images.push({ pos, attrs: node.attrs, touched: ranges.some(r => r.from < pos + node.nodeSize && r.to > pos) });
          });
          const seen = new Set<unknown>();
          for (const image of images.sort((a,b) => Number(a.touched) - Number(b.touched))) {
            if (!image.attrs.imageId || seen.has(image.attrs.imageId)) tr.setNodeMarkup(image.pos, undefined, renewImageIdentity(image.attrs, () => crypto.randomUUID()));
            else seen.add(image.attrs.imageId);
          }
          for (const { pos, cardId } of plan) tr.setNodeAttribute(pos, "cardId", cardId);
          const cut: ReturnType<typeof clozeCutKey.getState> = transactions.find(transaction => transaction.getMeta(clozeCutKey))?.getMeta(clozeCutKey);
          repairClozeIds(tr, mapping, oldBlocks, ranges, cut);
          // Cut clozes take their context to the paste; the others keep theirs.
          carryClozeContext(tr, mapping, oldBlocks, cut);
          const paste: ReturnType<typeof clozePasteKey.getState> = transactions.find(transaction => transaction.getMeta(clozePasteKey))?.getMeta(clozePasteKey);
          if (paste) assignPastedClozes(tr, paste);
          if (!tr.docChanged) return null;
          if (transactions.some((transaction) => transaction.getMeta(ySyncPluginKey)?.isChangeOrigin)) {
            tr.setMeta(flashcardIdsKey, true);
          }
          return tr;
        },
        props: {
          handleDOMEvents: { copy: clipboard.copy, cut: clipboard.cut },
          handlePaste: clipboard.paste,
          transformPasted(slice, view) {
            // Internal drops keep the dragged slice: move/copy modifiers can
            // change after dragstart. Duplicate repair above renews copy ids.
            if (slice === view.dragging?.slice) return slice;
            // A pasted copy of a cloze note is a note of its own.
            const notes = new Map<string, string>();
            const map = (fragment: import("@tiptap/pm/model").Fragment): import("@tiptap/pm/model").Fragment => Fragment.fromArray(Array.from({ length: fragment.childCount }, (_, i) => {
              const node = fragment.child(i);
              const note = validatedClozeNote(node.attrs.clozeNote);
              if (note && !notes.has(note)) notes.set(note, crypto.randomUUID());
              if (isImageNode(node)) {
                return node.type.create(renewImageIdentity(node.attrs, () => crypto.randomUUID()), node.content, node.marks);
              }
              const childContent = map(node.content);
              const copied = note ? node.type.create({ ...node.attrs, clozeNote: notes.get(note) }, childContent, node.marks)
                : node.copy(childContent);
              return renewClipboardClozeBlock(copied);
            }));
            return new Slice(map(slice.content), slice.openStart, slice.openEnd);
          },
        },
      }),
      new Plugin({
        key: decorationsKey,
        state: {
          init: (_, { doc }) => buildDecorations(doc, { byId: new Map(), now: Date.now() }),
          apply(tr, value): DecorationsState {
            const update = tr.getMeta(decorationsKey) as Schedules | undefined;
            if (update) return !tr.docChanged && sameDots(value.schedules, update)
              ? { ...value, schedules: update } : buildDecorations(tr.doc, update);
            const hoveredGroup = tr.getMeta(groupHoverKey) as string | null | undefined;
            if (hoveredGroup !== undefined) return { ...value, hoveredGroup };
            if (!tr.docChanged) return value;
            const { schedules } = value;
            // Attribute-only edits (joining clozes, assigning ids, undo) have
            // no mapped text ranges, but change the cards and their info dot.
            // Redraw the nodes they name rather than the whole note.
            const ranges = editedRanges(tr);
            // Yjs loads the note in one replacement. Build its decorations
            // together instead of finding and adding them one block at a time.
            if (!ranges?.length || ranges.some(({ from, to }) => from === 0 && to === tr.doc.content.size)) {
              return buildDecorations(tr.doc, schedules);
            }
            const notes = clozeNotesOf(tr.doc);
            if (cardGroupsOf(tr.doc).length || cardGroupsOf(tr.before).length || touchesNotes(tr, value.notes, notes, ranges)) {
              return buildDecorations(tr.doc, schedules);
            }
            let next = value.set.map(tr.mapping, tr.doc);
            const seen = new Set<number>();
            for (const { from, to } of ranges) {
              for (const { node, pos } of collectBlocks(tr.doc, from, to)) {
                if (seen.has(pos)) continue;
                seen.add(pos);
                const end = pos + node.nodeSize;
                const stale = next
                  .find(pos, end)
                  // A formula's dot at this block's end belongs to the formula.
                  .filter((decoration) => decoration.from >= pos && decoration.to <= end
                    && !(decoration.from === end && decoration.spec.leading));
                next = next.remove(stale).add(tr.doc, blockDecorations(node, pos, schedules));
              }
            }
            return { ...value, set: next, schedules, notes };
          },
        },
        props: {
          handleKeyDown(view, event) {
            if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return false;
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            if (!direction) return false;
            const { selection } = view.state;
            if (!(selection instanceof TextSelection) || (!selection.empty && !event.shiftKey)) return false;
            const { $head } = selection;
            if (!isCardBlock($head.parent)) return false;
            const start = $head.start();
            const markers = parseBlock($head.parent).clozes.flatMap(({ open, close }) => [open, close]);
            let offset = $head.parentOffset;
            // These positions draw at the same place as the adjacent visible
            // text. Cross the marker and then move by one visible character.
            for (const { from, to } of markers) {
              if (direction > 0 && offset >= from && offset < to) offset = to;
              if (direction < 0 && offset > from && offset <= to) offset = from;
            }
            let target = offset + direction;
            for (const { from, to } of markers) {
              if (target > from && target < to) target = direction > 0 ? to : from;
            }
            const atMarkerBoundary = markers.some(({ from, to }) => target === from || target === to);
            if (target === $head.parentOffset + direction && !atMarkerBoundary) return false;
            target = Math.max(0, Math.min($head.parent.content.size, target)) + start;
            // Avoid native cursor movement through zero-size text, which can
            // scroll the entire page to the hidden marker's caret rectangle.
            view.dispatch(view.state.tr.setSelection(TextSelection.create(
              view.state.doc, event.shiftKey ? selection.anchor : target, target,
            )));
            return true;
          },
          decorations(state) {
            const value = decorationsKey.getState(state);
            if (!value) return null;
            const { set, groups, hoveredGroup } = value;
            const dynamic: Decoration[] = [];
            const active = activeBlock(state, set);
            if (active) dynamic.push(active);
            for (const group of groups) {
              if (state.selection.head >= group.from && state.selection.head < group.to && group.closer !== null) {
                dynamic.push(Decoration.node(group.closer, group.to, { class: "card-group-active" }));
              }
              if (group.node.attrs.cardId === hoveredGroup) {
                for (const { node, pos } of group.answers) dynamic.push(Decoration.node(pos, pos + node.nodeSize, { class: "card-group-answer-hover" }));
              }
            }
            return dynamic.length ? set.add(state.doc, dynamic) : set;
          },
        },
      }),
    ];
  },
});
