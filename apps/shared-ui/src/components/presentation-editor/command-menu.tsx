import type { LucideIcon } from "lucide-react";
import type { EditorCommand } from "@pptx-editor.dev/core/contracts";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { menuRowClass } from "../ui/surface";
import { Kbd } from "../ui/kbd";
import { presentationCommandHint, presentationHint } from "./shortcuts";

export function ShortcutHint({ command, id }: { command?: EditorCommand; id?: string }) {
  const hint = command ? presentationCommandHint(command) : id && presentationHint(id);
  return hint ? <Kbd className="ml-auto shrink-0">{hint}</Kbd> : null;
}

export type PresentationAction = readonly [label: string, icon: LucideIcon, command: EditorCommand];
export function MenuIcon({ icon: Icon }: { icon: LucideIcon }) {
  return <Icon aria-hidden="true" className="size-4 shrink-0" />;
}
function isDestructive(command: EditorCommand) {
  return command.type === "delete" || command.type === "deleteSlides" || command.type === "deleteRow" || command.type === "deleteColumn";
}

export function presentationCommandRowClass(command: EditorCommand) {
  return cn(menuRowClass, isDestructive(command) && "text-destructive enabled:hover:bg-destructive/10 enabled:hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive dark:enabled:hover:bg-destructive/20 dark:focus-visible:bg-destructive/20");
}

export function CommandItems({ editor, actions }: { editor: PptxEditorInstance; actions: readonly PresentationAction[] }) {
  return actions.map(([label, icon, command]) => <DropdownMenuItem key={label} variant={isDestructive(command) ? "destructive" : "default"} disabled={!editor.can(command).ok} onClick={() => { editor.exec(command); editor.focus(); }}><MenuIcon icon={icon} />{label}<ShortcutHint command={command} /></DropdownMenuItem>);
}
export function CommandSubmenu({ editor, label, icon, actions }: { editor: PptxEditorInstance; label: string; icon: LucideIcon; actions: readonly PresentationAction[] }) {
  return <DropdownMenuSub><DropdownMenuSubTrigger><MenuIcon icon={icon} />{label}</DropdownMenuSubTrigger><DropdownMenuSubContent><CommandItems editor={editor} actions={actions} /></DropdownMenuSubContent></DropdownMenuSub>;
}
