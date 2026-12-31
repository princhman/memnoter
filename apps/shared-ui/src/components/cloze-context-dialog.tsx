import { useState } from "react";
import type { Editor } from "@tiptap/core";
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

function Picker({ editor, cardId }: Request) {
  // The note as it was when the dialog opened.
  const [choices] = useState(() => clozeContextChoices(editor.state.doc, cardId));
  const [chosen, setChosen] = useState(() => new Set(choices?.filter((choice) => choice.chosen).map((choice) => choice.node)));
  if (!choices) return null;

  const toggle = (node: Node) => setChosen((old) => {
    const next = new Set(old);
    if (!next.delete(node)) next.add(node);
    return next;
  });
  const save = () => {
    // Sync can change the note meanwhile: find each choice again, by identity
    // if it is untouched and by its id if it was edited.
    const positions: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return true;
      if (chosen.has(node) || [...chosen].some((old) => old.attrs.cardId && old.attrs.cardId === node.attrs.cardId)) positions.push(pos);
      return false;
    });
    const tr = editor.state.tr;
    if (editor.isEditable && setClozeContext(tr, cardId, positions)) editor.view.dispatch(tr);
    close();
  };

  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>Edit context</DialogTitle>
        <DialogDescription>Choose what else this cloze shows in review.</DialogDescription>
      </DialogHeader>
      <ul className="max-h-[55dvh] overflow-y-auto">
        {choices.map(({ pos, node, section, fixed, segments }, index) => <li key={pos}>
          {section !== (choices[index - 1]?.section ?? "") && <p className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">{section}</p>}
          <label className={`flex gap-2.5 rounded-md px-2 py-1.5 ${fixed ? "bg-muted" : "cursor-pointer hover:bg-accent hover:text-accent-foreground"}`}>
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-primary" checked={fixed || chosen.has(node)} disabled={fixed}
              // Open at the cloze, with its neighbours in view.
              ref={fixed && !choices[index - 1]?.fixed ? (input) => input?.scrollIntoView({ block: "center" }) : undefined}
              onChange={() => toggle(node)} />
            <span className="min-w-0 flex-1 text-left"><Segments segments={segments} /></span>
          </label>
        </li>)}
      </ul>
      <DialogFooter>
        <DialogClose render={<Button variant="outline">Cancel</Button>} />
        <Button onClick={save}>Save</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
