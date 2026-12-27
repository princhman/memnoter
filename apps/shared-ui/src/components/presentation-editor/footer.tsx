import { useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "../ui/dialog";
import { Input } from "../ui/input";
import { Button } from "../ui/button";
export function PresentationFooter({ editor, close }: { editor: PptxEditorInstance; close: () => void }) {
  const [initial] = useState(() => editor.snapshot());
  const [numbers, setNumbers] = useState(initial.slideNumbers);
  const [footer, setFooter] = useState(initial.footer ?? "");
  const [date, setDate] = useState(initial.dateTime?.text ?? "");
  const [error, setError] = useState("");
  return <Dialog open onOpenChange={open => { if (!open) close(); }}><DialogContent><DialogHeader><DialogTitle>Slide numbers and footer</DialogTitle></DialogHeader><form className="flex flex-col gap-3" onSubmit={event => {
    event.preventDefault(); const commands: EditorCommand[] = [];
    if (numbers !== initial.slideNumbers) commands.push({ type: "setSlideNumbers", show: numbers });
    if (footer !== (initial.footer ?? "")) commands.push({ type: "setFooter", show: !!footer.trim(), ...(footer.trim() ? { text: footer.trim() } : {}) });
    if (date !== (initial.dateTime?.text ?? "")) commands.push({ type: "setDateTime", show: !!date.trim(), fixed: true, ...(date.trim() ? { text: date.trim() } : {}) });
    if (commands.some(command => !editor.can(command).ok)) { setError("This layout has no placeholder for one of these fields."); return; }
    const historyGroup = editor.beginHistoryGroup();
    try { for (const command of commands) editor.exec(command, { historyGroup }); } finally { historyGroup.end(); }
    close(); editor.focus();
  }}><label className="flex items-center gap-2 text-sm"><input className="accent-primary" type="checkbox" checked={numbers} onChange={event => setNumbers(event.target.checked)} />Slide numbers</label><label className="flex flex-col gap-1 text-sm">Footer<Input value={footer} onChange={event => setFooter(event.target.value)} maxLength={1024} /></label><label className="flex flex-col gap-1 text-sm">Date or time<Input value={date} onChange={event => setDate(event.target.value)} maxLength={1024} /></label>{error && <p role="alert" className="text-sm text-destructive">{error}</p>}<DialogFooter><Button type="button" variant="ghost" onClick={close}>Cancel</Button><Button type="submit">Apply to all slides</Button></DialogFooter></form></DialogContent></Dialog>;
}
