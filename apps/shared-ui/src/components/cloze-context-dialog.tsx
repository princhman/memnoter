import { useMemo, useState } from "react";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import type { Node } from "@tiptap/pm/model";
import { createStore, useSelector } from "@tanstack/react-store";
import { Segments } from "@/components/card-face";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clozeContextChoices } from "@/lib/cards";
import { setClozeContext } from "@/lib/cloze-context";

type Request = { editor: Editor; cardId: string };
const requestStore = createStore<Request | null>(null);

export function requestClozeContext(editor: Editor, cardId: string) {
  requestStore.setState(() => ({ editor, cardId }));
}

const close = () => requestStore.setState(() => null);

export function ClozeContextDialog({ editor }: { editor: Editor | null }) {
  const request = useSelector(requestStore, (state) => state);
  if (!editor || request?.editor !== editor) return null;
  return <Picker key={request.cardId} {...request} />;
}

// A block's identity while the dialog is open. Sync and undo rebuild every
// editor node, but the Yjs element behind an unchanged or edited block stays.
function blockKeys(editor: Editor) {
  const keys = new Map<Node, object>();
  ySyncPluginKey.getState(editor.state)?.binding?.mapping.forEach((node: Node | Node[], type: object) => {
    if (!Array.isArray(node)) keys.set(node, type);
  });
  return (node: Node): object => keys.get(node) ?? node;
}

function Picker({ editor, cardId }: Request) {
  const doc = useEditorState({ editor, selector: ({ editor }) => editor.state.doc });
  const choices = useMemo(() => clozeContextChoices(doc, cardId), [doc, cardId]);
  const keyOf = blockKeys(editor);
  // What is ticked, by identity and by block id, so a rebuilt block is found.
  const [chosen, setChosen] = useState(() => new Map(choices?.filter((choice) => choice.chosen)
    .map((choice) => [keyOf(choice.node), choice.node.attrs.cardId as string | null])));
  const find = (key: object, id: string | null) => choices?.find((choice) => !choice.fixed && keyOf(choice.node) === key)
    ?? (id ? choices?.find((choice) => !choice.fixed && choice.node.attrs.cardId === id) : undefined);
  const found = [...chosen].map(([key, id]) => find(key, id));
  const ticked = new Set(found.flatMap((choice) => choice ? [choice.pos] : []));
  const removed = found.filter((choice) => !choice).length;

  const toggle = (node: Node, checked: boolean) => setChosen((old) => {
    const next = new Map(old);
    for (const [key, id] of old) if (find(key, id)?.node === node) next.delete(key);
    if (checked) next.set(keyOf(node), node.attrs.cardId);
    return next;
  });
  const save = () => {
    const tr = editor.state.tr;
    if (setClozeContext(tr, cardId, [...ticked].sort((a, b) => a - b))) editor.view.dispatch(tr);
    close();
  };

  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Edit context</DialogTitle>
        <DialogDescription>Choose what else this cloze shows in review.</DialogDescription>
      </DialogHeader>
      {!choices && <p role="alert">This cloze is no longer in the note.</p>}
      {choices && removed > 0 && <p role="alert" className="text-destructive">
        {removed === 1 ? "A chosen block was" : `${removed} chosen blocks were`} removed from the note. Check the list before saving.
      </p>}
      {choices && <ul className="max-h-[55dvh] overflow-y-auto">
        {choices.map(({ pos, node, section, fixed, segments }, index) => <li key={pos}>
          {section !== (choices[index - 1]?.section ?? "") && <p className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">{section}</p>}
          <label className={`flex gap-2.5 rounded-md px-2 py-1.5 ${fixed ? "bg-muted" : "cursor-pointer hover:bg-accent hover:text-accent-foreground"}`}>
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={fixed || ticked.has(pos)} disabled={fixed}
              // Open at the cloze, with its neighbours in view.
              ref={fixed && !choices[index - 1]?.fixed ? scrollToCloze : undefined}
              onChange={(event) => toggle(node, event.target.checked)} />
            <span className="min-w-0 flex-1 text-left">{segments.length ? <Segments segments={segments} /> : <span className="text-muted-foreground">Empty block</span>}</span>
          </label>
        </li>)}
      </ul>}
      <DialogFooter>
        <DialogClose render={<Button variant="outline">Cancel</Button>} />
        <Button onClick={save} disabled={!choices || !editor.isEditable}>Save</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

// One function for every render, so React only calls it when the row appears.
function scrollToCloze(input: HTMLInputElement | null) {
  input?.scrollIntoView({ block: "center" });
}
