import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui/dropdown-menu";
export type PresentationAction = readonly [string, EditorCommand];
export function CommandItems({ editor, actions }: { editor: PptxEditorInstance; actions: readonly PresentationAction[] }) {
  return actions.map(([label, command]) => <DropdownMenuItem key={label} disabled={!editor.can(command).ok} onClick={() => { editor.exec(command); editor.focus(); }}>{label}</DropdownMenuItem>);
}
export function CommandSubmenu({ editor, label, actions }: { editor: PptxEditorInstance; label: string; actions: readonly PresentationAction[] }) {
  return <DropdownMenuSub><DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger><DropdownMenuSubContent><CommandItems editor={editor} actions={actions} /></DropdownMenuSubContent></DropdownMenuSub>;
}
