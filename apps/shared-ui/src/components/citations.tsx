import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSelector } from "@tanstack/react-store";
import { Popover } from "@base-ui/react/popover";
import { Extension, type Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { ReactRenderer, useEditorState } from "@tiptap/react";
import Suggestion from "@tiptap/suggestion";
import { BookText, Globe, Quote as QuoteIcon } from "lucide-react";
import { InsertMenu, type InsertItem, type InsertMenuHandle, type InsertMenuProps } from "./insert-menu";
import { suggestionLayout } from "./suggestion-layout";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { surfaceClass } from "./ui/surface";
import { CITE_PREFIX, citationContent, citationKey, citationRuns, noteFormatter, quoteContent, setCitationLibrary, setLocator, type CitationRun } from "@/lib/citations";
import { createCitationFormatter } from "@/lib/references";
import { useReferences, type ReferenceLibrary } from "@/lib/references/library";
import { appStore } from "@/lib/store";
import { useDocuments } from "@/lib/use-documents";

const suggestionKey = new PluginKey("citation-suggest");

/** "vaswani p. 4" filters by "vaswani" and cites page 4. */
function splitQuery(query: string) {
  const found = /(?:^|[\s,]+)pp?\.?\s*(\d[\d–-]*)\s*$/i.exec(query);
  return { filter: (found ? query.slice(0, found.index) : query).trim(), locator: found?.[1] ?? "" };
}

/** The module's references in Files order, each followed by its quotes. */
function pickerItems(library: ReferenceLibrary, query: string): InsertItem[] {
  const { filter, locator } = splitQuery(query);
  const terms = filter.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => terms.every(term => text.toLocaleLowerCase().includes(term));
  const formatter = createCitationFormatter(library.references.map(reference => ({ ...reference.csl, id: reference.id })));
  const groups = [...library.groups, { id: null, name: library.groups.length ? "No group" : "References" }];
  return groups.flatMap(group => library.references.filter(reference => reference.group_id === group.id).flatMap(reference => {
    const title = reference.csl.title || "Untitled";
    const label = formatter.label(reference.id);
    const detail = locator ? `${label}, p. ${locator}` : label;
    const text = `${title} ${label} ${reference.citation_key} ${reference.csl.author?.map(name => name.family ?? name.literal).join(" ")}`;
    const shared = { group: group.name, keywords: [], hint: "", detail };
    const items: InsertItem[] = [];
    if (matches(text)) items.push({
      ...shared, id: reference.id, title, icon: BookText,
      label: <span className="block max-w-[min(20rem,50vw)] truncate">{title}</span>,
      run: (editor, range) => {
        const content = citationContent(editor.state.doc, library.references, reference.id, locator, appStore.state.citationStyle);
        if (content) editor.chain().focus().insertContentAt(range, [content, { type: "text", text: " " }]).run();
      },
    });
    for (const quote of library.quotes) {
      if (quote.reference_id !== reference.id || !matches(`${text} ${quote.text}`)) continue;
      items.push({
        ...shared, id: quote.id, title: quote.text, icon: QuoteIcon,
        label: <span className="block max-w-[min(20rem,50vw)] truncate text-muted-foreground">{quote.text}</span>,
        run: (editor, range) => {
          const content = quoteContent(editor.state.doc, library.references, reference.id, quote.text, locator, appStore.state.citationStyle);
          if (content) editor.chain().focus().insertContentAt(range, content).run();
        },
      });
    }
    return items;
  }));
}

/** Typing "[@" picks one of the module's references. */
export const CitationSuggest = Extension.create<{ library: () => ReferenceLibrary | undefined }>({
  name: "citation-suggest",
  priority: 202,
  addOptions: () => ({ library: () => undefined }),
  addProseMirrorPlugins() {
    const { library } = this.options;
    return [Suggestion<InsertItem, InsertItem>({
      editor: this.editor, pluginKey: suggestionKey, char: "[@", allowSpaces: true, allowedPrefixes: null,
      ...suggestionLayout(this.editor),
      items: ({ query }) => { const current = library(); return current ? pickerItems(current, query) : []; },
      allow: ({ state, range }) => citationKey.getState(state)!.enabled &&
        state.doc.resolve(range.from).parent.type.allowsMarkType(state.schema.marks.link),
      command: ({ editor, range, props }) => props.run(editor, range, { insertImages: () => {} }),
      render: () => {
        let renderer: ReactRenderer<InsertMenuHandle, InsertMenuProps> | null = null;
        let unmount: (() => void) | null = null;
        const empty = (items: InsertItem[]) => items.length ? undefined : library()?.references.length ? "No matches" : "No references in this module";
        return {
          onStart: props => {
            renderer = new ReactRenderer(InsertMenu, { props: { ...props, empty: empty(props.items) }, editor: props.editor, className: "z-50" });
            unmount = props.mount?.(renderer.element) ?? null;
          },
          onUpdate: props => renderer?.updateProps({ ...props, empty: empty(props.items) }),
          onKeyDown: props => renderer?.ref?.onKeyDown(props) ?? false,
          onExit: () => { unmount?.(); renderer?.destroy(); renderer = null; unmount = null; },
        };
      },
    })];
  },
});

/** Keeps the note's citations current and shows the entry of a clicked one. */
export function NoteCitations({ editor, moduleId, ready, onLibrary }: {
  editor: Editor | null; moduleId: string; ready: boolean; onLibrary: (library: ReferenceLibrary | undefined) => void;
}) {
  const enabled = useSelector(appStore, state => state.references);
  const { data } = useReferences(moduleId, enabled);
  const library = enabled ? data : undefined;
  const style = useSelector(appStore, state => state.citationStyle);
  const [open, setOpen] = useState<{ key: string; from: number; anchor: Element } | null>(null);

  useEffect(() => {
    onLibrary(library);
    if (!editor || editor.isDestroyed || !ready) return;
    setCitationLibrary(editor.view, { enabled, references: library?.references ?? null, style });
    editor.view.dom.toggleAttribute("data-citations", enabled);
  }, [editor, ready, enabled, library, style, onLibrary]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !enabled) return setOpen(null);
    const dom = editor.view.dom;
    const click = (event: Event) => {
      const anchor = (event.target as Element).closest(`a[href^="${CITE_PREFIX}"]`);
      if (!anchor) return;
      event.preventDefault();
      const pos = editor.view.posAtDOM(anchor, 0);
      const run = citationRuns(editor.state.doc).find(run => run.from <= pos && pos < run.to);
      if (run) setOpen({ key: run.key, from: run.from, anchor });
    };
    dom.addEventListener("click", click);
    return () => dom.removeEventListener("click", click);
  }, [editor, enabled]);

  return editor && library && open ? <CitationPopover editor={editor} library={library} open={open} onClose={() => setOpen(null)} /> : null;
}

function CitationPopover({ editor, library, open, onClose }: {
  editor: Editor; library: ReferenceLibrary; open: { key: string; from: number; anchor: Element }; onClose: () => void;
}) {
  const navigate = useNavigate();
  const { data: documents = [] } = useDocuments(undefined, true);
  // The citation is rewritten as its page changes, so find it again each time.
  const run = useEditorState({ editor, selector: ({ editor }) => citationRuns(editor.state.doc)
    .filter(run => run.key === open.key)
    .sort((a, b) => Math.abs(a.from - open.from) - Math.abs(b.from - open.from))[0] });
  const reference = library.references.find(reference => reference.id === run?.id);
  const style = useSelector(appStore, state => state.citationStyle);
  const entry = useMemo(() => reference && noteFormatter(editor.state.doc, library.references, style, reference.id)
    .entries.find(entry => entry.id === reference.id), [editor, library, reference, style]);
  const page = documents.find(doc => doc.id === reference?.saved_page_file_id);
  // A rewritten citation is a new element.
  const [anchor, setAnchor] = useState(open.anchor);
  useLayoutEffect(() => {
    if (!run) return;
    const { node } = editor.view.domAtPos(run.from + 1);
    const next = (node instanceof Element ? node : node.parentElement)?.closest("a");
    if (next) setAnchor(next);
  }, [editor, run?.from, run?.text, open]);

  if (!run) return null;
  return <Popover.Root open onOpenChange={next => { if (!next) onClose(); }}>
    <Popover.Portal>
      <Popover.Positioner anchor={anchor} side="bottom" align="start" sideOffset={8} collisionPadding={8} className="z-50">
        <Popover.Popup initialFocus={false} finalFocus={false} className={`${surfaceClass} flex w-[min(24rem,var(--available-width))] flex-col gap-3 p-3 text-sm outline-none`}>
          <Popover.Title className="sr-only">Reference</Popover.Title>
          {entry
            ? <p className="break-words">{entry.runs.map((run, index) => run.italic ? <i key={index}>{run.text}</i> : <span key={index}>{run.text}</span>)}</p>
            : <p className="text-muted-foreground">This reference is not in this module.</p>}
          {reference && <div className="flex items-center gap-2">
            {editor.isEditable && <PageField key={run.key} run={run} onChange={locator => setLocator(editor.view, run, library.references, locator)} />}
            {page && <Button variant="outline" size="sm" className="ml-auto" onClick={() => {
              onClose();
              void navigate({ to: "/files/$documentId", params: { documentId: page.id } });
            }}><Globe />Open page copy</Button>}
          </div>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

function PageField({ run, onChange }: { run: CitationRun; onChange: (locator: string) => void }) {
  const [value, setValue] = useState(run.locator);
  const apply = () => { if (value.trim() !== run.locator) onChange(value.trim()); };
  return <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); apply(); }}>
    <Label htmlFor="citation-page">Page</Label>
    <Input id="citation-page" className="h-8 w-24" value={value} onChange={event => setValue(event.target.value)} onBlur={apply} />
  </form>;
}
