/**
 * Citations in notes, stored only as things every released build already knows,
 * so none of them deletes it on sync:
 *
 * - a citation is its in-text citation, "(Smith, 2024)", with a `link` mark to
 *   `#cite:<reference id>?k=<key>&p=<page>&t=<text written>`;
 * - a bibliography is a `codeBlock` in the language "bibliography" holding the
 *   entries as text.
 *
 * With References on, the stored text is kept up to date with the library.
 * Only text the app wrote (`t`) is ever replaced.
 */
import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { createCitationFormatter, type BibliographyEntry, type CitationStyle } from "./references/format.ts";
import type { CslItem } from "./references/csl.ts";

export const CITE_PREFIX = "#cite:";
export const BIBLIOGRAPHY = "bibliography";

export type CiteData = { id: string; key: string; locator: string; text: string };
export type CitationRun = CiteData & { from: number; to: number };
/** The part of a stored reference citations need. */
export type CitedReference = { id: string; csl: CslItem; aliases?: string[] };

/** The id a citation's reference is listed under, once duplicates are merged. */
export const listedId = (references: CitedReference[], id: string) =>
  references.find(reference => reference.id === id || reference.aliases?.includes(id))?.id ?? id;

export function citeHref({ id, key, locator, text }: CiteData) {
  const params = new URLSearchParams({ k: key, ...(locator ? { p: locator } : {}), t: text });
  return `${CITE_PREFIX}${encodeURIComponent(id)}?${params}`;
}

export function parseCiteHref(href: unknown): CiteData | null {
  if (typeof href !== "string" || !href.startsWith(CITE_PREFIX)) return null;
  const query = href.indexOf("?");
  if (query < 0) return null;
  const params = new URLSearchParams(href.slice(query + 1));
  const id = decodeURIComponent(href.slice(CITE_PREFIX.length, query));
  const text = params.get("t");
  if (!id || !text) return null;
  return { id, key: params.get("k") ?? "", locator: params.get("p") ?? "", text };
}

const citeMark = (node: Node) => node.marks.find(mark => mark.type.name === "link" && parseCiteHref(mark.attrs.href));

/** Every citation, in document order. Text split by other marks is one run. */
export function citationRuns(doc: Node) {
  const runs: (CitationRun & { href: string; content: string })[] = [];
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    const href: string | undefined = citeMark(node)?.attrs.href;
    const data = parseCiteHref(href);
    if (!data) return;
    const last = runs[runs.length - 1];
    if (last && last.to === pos && last.href === href) {
      last.to += node.nodeSize;
      last.content += node.text;
    } else runs.push({ ...data, href: href!, from: pos, to: pos + node.nodeSize, content: node.text! });
  });
  return runs;
}

/** The run is exactly what the app wrote, so it behaves as one object. */
const intact = (run: { content: string; text: string }) => run.content === run.text;
const runAt = (doc: Node, inside: (run: CitationRun) => boolean) => citationRuns(doc).find(run => intact(run) && inside(run));

export const isBibliography = (node: Node) => node.type.name === "codeBlock" && node.attrs.language === BIBLIOGRAPHY;

/** Formats the works this note cites, which decides 2024a, initials and numbers. */
export function noteFormatter(doc: Node, references: CitedReference[], style: CitationStyle = "apa", also?: string) {
  // In the order first cited, which numbers them in IEEE and Vancouver.
  const cited = new Set(citationRuns(doc).map(run => listedId(references, run.id)));
  if (also) cited.add(listedId(references, also));
  const items = references.filter(reference => cited.has(reference.id)).map(reference => ({ ...reference.csl, id: reference.id }));
  const formatter = createCitationFormatter(items, { style, order: [...cited] });
  return { formatter, entries: formatter.bibliography() };
}

export const bibliographyText = (entries: BibliographyEntry[]) => entries.map(entry => entry.text).join("\n\n");

/** Brings stored citations and bibliographies up to date; null when they are. */
export function refreshCitations(state: EditorState, references: CitedReference[], style?: CitationStyle): Transaction | null {
  if (!references.length) return null;
  const runs = citationRuns(state.doc);
  const { formatter, entries } = noteFormatter(state.doc, references, style);
  const { link } = state.schema.marks;
  const tr = state.tr;
  // Backwards, so earlier positions stay true.
  for (const run of [...runs].reverse()) {
    const next = formatter.cite([{ id: listedId(references, run.id), locator: run.locator }]);
    const start = run.content.indexOf(run.text);
    if (!next || start < 0) continue;
    // Two devices updating one citation at once leaves it written twice.
    let end = start + run.text.length;
    while (run.content.startsWith(run.text, end)) end += run.text.length;
    if (run.content === next && next === run.text) continue;
    // Anything typed against the citation is the writer's, not part of it.
    tr.removeMark(run.from + end, run.to, link).removeMark(run.from, run.from + start, link);
    const marks = state.doc.resolve(run.from + start + 1).marks().filter(mark => mark.type !== link);
    const mark = link.create({ href: citeHref({ ...run, text: next }) });
    tr.replaceWith(run.from + start, run.from + end, state.schema.text(next, [...marks, mark]));
  }
  const bibliography = bibliographyText(entries);
  const blocks: { node: Node; pos: number }[] = [];
  tr.doc.descendants((node, pos) => { if (isBibliography(node)) blocks.push({ node, pos }); });
  for (const { node, pos } of blocks.reverse()) {
    if (node.textContent === bibliography) continue;
    if (bibliography) tr.replaceWith(pos + 1, pos + node.nodeSize - 1, state.schema.text(bibliography));
    else tr.delete(pos + 1, pos + node.nodeSize - 1);
  }
  return tr.docChanged ? tr : null;
}

type CitationState = { enabled: boolean; references: CitedReference[] | null; style: CitationStyle };
export const citationKey = new PluginKey<CitationState>("citations");

/** Tells the editor whether References is on, what the module holds and the style. */
export function setCitationLibrary(view: EditorView, next: CitationState) {
  view.dispatch(view.state.tr.setMeta(citationKey, next));
  if (!next.enabled || !next.references || !view.editable) return;
  const update = refreshCitations(view.state, next.references, next.style);
  if (update) view.dispatch(update.setMeta("addToHistory", false));
}

export function citationContent(doc: Node, references: CitedReference[], id: string, locator: string, style?: CitationStyle) {
  const text = noteFormatter(doc, references, style, id).formatter.cite([{ id: listedId(references, id), locator }]);
  if (!text) return null;
  const href = citeHref({ id, key: crypto.randomUUID().slice(0, 8), locator, text });
  return { type: "text", text, marks: [{ type: "link", attrs: { href } }] };
}

/** A quote as a blockquote, its citation ending the last paragraph. */
export function quoteContent(doc: Node, references: CitedReference[], id: string, quote: string, locator: string, style?: CitationStyle) {
  const citation = citationContent(doc, references, id, locator, style);
  if (!citation) return null;
  const lines = quote.split("\n").filter(Boolean);
  return {
    type: "blockquote",
    content: lines.map((text, index) => ({
      type: "paragraph",
      content: index < lines.length - 1 ? [{ type: "text", text }] : [{ type: "text", text: `${text} ` }, citation],
    })),
  };
}

export function bibliographyContent(doc: Node, references: CitedReference[], style?: CitationStyle) {
  const text = bibliographyText(noteFormatter(doc, references, style).entries);
  return { type: "codeBlock", attrs: { language: BIBLIOGRAPHY }, content: text ? [{ type: "text", text }] : [] };
}

/** Rewrites one citation's page. */
export function setLocator(view: EditorView, run: CitationRun, references: CitedReference[], locator: string) {
  const { state } = view;
  const { link } = state.schema.marks;
  const text = noteFormatter(state.doc, references, citationKey.getState(state)?.style).formatter.cite([{ id: listedId(references, run.id), locator }]);
  if (!text) return;
  const mark = link.create({ href: citeHref({ ...run, locator, text }) });
  const marks = state.doc.resolve(run.from + 1).marks().filter(each => each.type !== link);
  view.dispatch(state.tr.replaceWith(run.from, run.to, state.schema.text(text, [...marks, mark])));
}

function bibliographyWidget(entries: BibliographyEntry[], selected: boolean) {
  return (view: EditorView, getPos: () => number | undefined) => {
    const element = document.createElement("section");
    element.className = `bibliography${selected ? " bibliography-selected" : ""}`;
    element.contentEditable = "false";
    element.setAttribute("aria-label", "Bibliography");
    for (const entry of entries) {
      const line = element.appendChild(document.createElement("p"));
      for (const run of entry.runs) {
        line.appendChild(run.italic ? Object.assign(document.createElement("i"), { textContent: run.text }) : document.createTextNode(run.text));
      }
    }
    if (!entries.length) {
      const empty = element.appendChild(document.createElement("p"));
      empty.className = "bibliography-empty";
      empty.textContent = "No citations in this note yet";
    }
    element.addEventListener("mousedown", event => {
      const pos = getPos();
      if (pos === undefined || !view.editable) return;
      event.preventDefault();
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
      view.focus();
    });
    return element;
  };
}

function decorations(state: EditorState) {
  const plugin = citationKey.getState(state)!;
  const found: Decoration[] = [];
  let entries: BibliographyEntry[] | undefined;
  state.doc.descendants((node, pos) => {
    if (!isBibliography(node)) return !node.isTextblock;
    if (!plugin.enabled || !plugin.references) {
      found.push(Decoration.node(pos, pos + node.nodeSize, { class: "bibliography-plain" }));
      return false;
    }
    entries ??= noteFormatter(state.doc, plugin.references, plugin.style).entries;
    const { selection } = state;
    const selected = selection instanceof NodeSelection && selection.from === pos;
    found.push(
      Decoration.widget(pos, bibliographyWidget(entries, selected), { side: -1, key: JSON.stringify([selected, entries.map(entry => entry.html)]), ignoreSelection: true }),
      Decoration.node(pos, pos + node.nodeSize, { class: "bibliography-source" }),
    );
    return false;
  });
  return DecorationSet.create(state.doc, found);
}

/** Keeps the caret out of a citation and a bibliography's stored text. */
function guardSelection(before: EditorState, state: EditorState): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.empty) return null;
  const { $head } = selection;
  if (isBibliography($head.parent)) return state.tr.setSelection(NodeSelection.create(state.doc, $head.before()));
  const run = runAt(state.doc, each => each.from < $head.pos && $head.pos < each.to);
  if (run) {
    const forward = before.selection.head < $head.pos;
    return state.tr.setSelection(TextSelection.create(state.doc, forward ? run.to : run.from));
  }
  // Links extend to what is typed after them; a citation must not.
  const marks = state.storedMarks ?? $head.marks();
  return marks.some(mark => parseCiteHref(mark.attrs.href)) ? state.tr.removeStoredMark(state.schema.marks.link) : null;
}

export const Citations = Extension.create({
  name: "citations",
  // Ahead of LinkEditor, which would open a citation's address.
  priority: 1000,

  addProseMirrorPlugins() {
    return [new Plugin<CitationState>({
      key: citationKey,
      state: {
        init: () => ({ enabled: false, references: null, style: "apa" }),
        apply: (tr, value) => tr.getMeta(citationKey) ?? value,
      },
      appendTransaction(transactions, before, state) {
        const { enabled, references, style } = citationKey.getState(state)!;
        if (!enabled) return null;
        // Never in answer to another device's edit: one that hasn't received a
        // reference's change yet would write the old text back, forever.
        const local = transactions.some(tr => tr.docChanged && !tr.getMeta(ySyncPluginKey)?.isChangeOrigin);
        return (local && references && refreshCitations(state, references, style)) || guardSelection(before, state);
      },
      props: {
        decorations,
        handleClick: (_view, _pos, event) => !!(event.target as Element).closest?.(`a[href^="${CITE_PREFIX}"]`),
        handleKeyDown(view, event) {
          if (!citationKey.getState(view.state)!.enabled || !view.editable) return false;
          const back = event.key === "Backspace";
          const { selection, doc } = view.state;
          if ((!back && event.key !== "Delete") || !selection.empty) return false;
          const { $head } = selection;
          const run = runAt(doc, each => (back ? each.to : each.from) === $head.pos);
          if (run) {
            view.dispatch(view.state.tr.delete(run.from, run.to));
            return true;
          }
          // Joining text into a bibliography would lose it: select the block.
          const edge = back ? $head.parentOffset === 0 : $head.parentOffset === $head.parent.content.size;
          if (!edge || !$head.depth) return false;
          const boundary = back ? $head.before() : $head.after();
          const neighbour = back ? doc.resolve(boundary).nodeBefore : doc.resolve(boundary).nodeAfter;
          if (!neighbour || !isBibliography(neighbour)) return false;
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(doc, back ? boundary - neighbour.nodeSize : boundary)));
          return true;
        },
      },
    })];
  },
});
