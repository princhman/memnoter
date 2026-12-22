import { Combobox } from "@base-ui/react/combobox";
import {
  Archive, ArchiveRestore, CalendarDays, CirclePause, CirclePlay, Download, Ellipsis, Flag, Pencil,
  Play, Plus, RotateCcw, Tag, X,
} from "lucide-react";
import { useMemo, useRef, useState, type RefObject } from "react";
import { exportCardsLabel } from "@/lib/card-export";
import type { CardFlag, TagCount } from "@/lib/card-state";
import { parseCardDueDate, type CardDueDate } from "@/lib/card-due-date";
import { cn } from "@/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import { menuHighlightClass, menuPopupClass, menuPrimitiveItemClass } from "../ui/surface";
import "./card-actions.css";

const flagNames = ["No flag", "Red", "Orange", "Green", "Blue", "Pink", "Turquoise", "Purple"] as const;
export const CARD_FLAGS = flagNames.map((name, flag) => ({ flag: flag as CardFlag, name }));

export function CardFlagIcon({ flag }: { flag: CardFlag }) {
  return <Flag className={cn("card-flag", flag !== 0 && "fill-current")} data-flag={flag} aria-hidden="true" />;
}

export function CardFlagOptions({ value, onSelect }: { value?: CardFlag; onSelect: (flag: CardFlag) => void }) {
  return <DropdownMenuRadioGroup value={value === undefined ? "" : String(value)} onValueChange={flag => onSelect(Number(flag) as CardFlag)}>
    {CARD_FLAGS.map(({ flag, name }) => <DropdownMenuRadioItem value={String(flag)} closeOnClick key={flag}
      onClick={() => { if (value === flag) onSelect(flag); }}>
      <CardFlagIcon flag={flag} />{name}
    </DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
}

export function CardFlagPicker({ value, onSelect, disabled }: {
  value?: CardFlag;
  onSelect: (flag: CardFlag) => void;
  disabled?: boolean;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={disabled} />}>
      <CardFlagIcon flag={value ?? 0} />Flag
    </DropdownMenuTrigger>
    <DropdownMenuContent><CardFlagOptions value={value} onSelect={onSelect} /></DropdownMenuContent>
  </DropdownMenu>;
}

export type CardAction =
  | "suspend" | "unsuspend" | "bury" | "unbury"
  | "tags" | "due" | "forget" | "study" | "edit";

export type CardActionsMenuProps = {
  onAction: (action: CardAction) => void;
  onFlag: (flag: CardFlag) => void;
  onExport?: () => void;
  flag?: CardFlag;
  canSuspend?: boolean;
  canUnsuspend?: boolean;
  canBury?: boolean;
  canUnbury?: boolean;
  canStudy?: boolean;
  canEdit?: boolean;
  include?: "all" | "secondary";
};

// Context menus and dropdowns use the same Base UI menu primitives.
export function CardActionMenuItems({
  onAction, onFlag, onExport, flag, canSuspend = true, canUnsuspend = true, canBury = true,
  canUnbury = true, canStudy = true, canEdit = false, include = "all",
}: CardActionsMenuProps) {
  return <>
    {include === "all" && canStudy && <DropdownMenuItem onClick={() => onAction("study")}><Play />Study selection</DropdownMenuItem>}
    {canEdit && <DropdownMenuItem onClick={() => onAction("edit")}><Pencil />Edit in note</DropdownMenuItem>}
    {canSuspend && <DropdownMenuItem onClick={() => onAction("suspend")}><CirclePause />Suspend</DropdownMenuItem>}
    {canUnsuspend && <DropdownMenuItem onClick={() => onAction("unsuspend")}><CirclePlay />Unsuspend</DropdownMenuItem>}
    {canBury && <DropdownMenuItem onClick={() => onAction("bury")}><Archive />Bury</DropdownMenuItem>}
    {canUnbury && <DropdownMenuItem onClick={() => onAction("unbury")}><ArchiveRestore />Unbury</DropdownMenuItem>}
    {include === "all" && <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><Flag />Flag</DropdownMenuSubTrigger>
        <DropdownMenuSubContent><CardFlagOptions value={flag} onSelect={onFlag} /></DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onClick={() => onAction("tags")}><Tag />Edit tags…</DropdownMenuItem>
    </>}
    {onExport && <DropdownMenuItem onClick={onExport}><Download />{exportCardsLabel}</DropdownMenuItem>}
    <DropdownMenuItem onClick={() => onAction("due")}><CalendarDays />Set due date…</DropdownMenuItem>
    <DropdownMenuItem onClick={() => onAction("forget")}><RotateCcw />Forget…</DropdownMenuItem>
  </>;
}

export function CardActionsMenu({ disabled, ...props }: CardActionsMenuProps & { disabled?: boolean }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="More card actions" disabled={disabled} />}>
      <Ellipsis />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end"><CardActionMenuItems {...props} /></DropdownMenuContent>
  </DropdownMenu>;
}

function tagKey(name: string) {
  return name.normalize("NFKC").trim().toLowerCase();
}

export function TagAutocomplete({ tags, onSelect, allowNew = false, includeParents = false, label = "Tag name", selected = [], inputRef }: {
  tags: readonly TagCount[];
  onSelect: (tag: string) => void;
  allowNew?: boolean;
  includeParents?: boolean;
  label?: string;
  selected?: readonly string[];
  inputRef?: RefObject<HTMLInputElement | null>;
}) {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(false);
  const entries = useMemo(() => {
    const known = new Map<string, number>();
    for (const { tag, count } of tags) {
      known.set(tag, count);
      const parts = tag.split("::");
      while (parts.length > 1) {
        parts.pop();
        const parent = parts.join("::");
        if (!known.has(parent)) known.set(parent, 0);
      }
    }
    return [...known.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
  }, [tags]);
  const selectedKeys = new Set(selected.map(tagKey));
  const clean = value.trim();
  const key = tagKey(clean);
  const matches = entries.filter(({ tag, count }) => (allowNew || count > 0 || includeParents) && tagKey(tag).includes(key) && !selectedKeys.has(tagKey(tag))).slice(0, 40);
  const canCreate = allowNew && clean && new TextEncoder().encode(clean).length <= 1024
    && clean.split("::").every(part => part.trim().length > 0)
    && !selectedKeys.has(key) && !entries.some(({ tag }) => tagKey(tag) === key);
  const suggestions = canCreate ? [{ tag: clean, count: -1 }, ...matches] : matches;

  return <Combobox.Root<{ tag: string; count: number }> items={suggestions} value={null} inputValue={value} open={open} onOpenChange={setOpen}
    onInputValueChange={(text, event) => { if (event.reason === "input-change") setValue(text); }}
    itemToStringLabel={item => item.tag} filter={null} autoHighlight openOnInputClick
    onValueChange={item => { if (item) { setOpen(false); onSelect(item.tag); setValue(""); } }}>
    <Combobox.Input ref={inputRef} aria-label={label} placeholder={allowNew ? "e.g. Biology::Cell" : "Search tags"} render={<Input />} />
    <Combobox.Portal>
      <Combobox.Positioner className="z-[65] outline-none" sideOffset={4}>
        <Combobox.Popup className={cn(menuPopupClass, "min-w-(--anchor-width)")}>
          <Combobox.Empty className="px-2 py-1 text-sm text-muted-foreground empty:hidden">No matching tags</Combobox.Empty>
          <Combobox.List className="max-h-52 overflow-y-auto">
            {suggestions.map(item => <Combobox.Item key={item.tag} value={item} className={cn(menuPrimitiveItemClass, menuHighlightClass)}>
              {item.count === -1 && <Plus />}
              <span className="max-w-xs truncate">{item.tag}</span>
              {item.count > 0 && <span className="ml-auto pl-3 tabular-nums text-muted-foreground">{item.count.toLocaleString()}</span>}
            </Combobox.Item>)}
          </Combobox.List>
        </Combobox.Popup>
      </Combobox.Positioner>
    </Combobox.Portal>
  </Combobox.Root>;
}

type CardDialogProps = { count: number; onClose: () => void };
type TagChanges = { add?: string[]; remove?: string[] };

export function CardTagEditor({ count, tags, onClose, onApply }: CardDialogProps & {
  tags: readonly TagCount[];
  onApply: (changes: TagChanges) => void;
}) {
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [selected, setSelected] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} initialFocus={input}>
      <DialogHeader>
        <DialogTitle>Edit tags</DialogTitle>
        <DialogDescription>{count.toLocaleString()} {count === 1 ? "card" : "cards"} selected</DialogDescription>
      </DialogHeader>
      <div className="flex gap-1" role="group" aria-label="Tag action">
        <Button size="sm" variant={mode === "add" ? "pressed" : "ghost"} aria-pressed={mode === "add"} onClick={() => { setMode("add"); setSelected([]); }}>Add tags</Button>
        <Button size="sm" variant={mode === "remove" ? "pressed" : "ghost"} aria-pressed={mode === "remove"} onClick={() => { setMode("remove"); setSelected([]); }}>Remove tags</Button>
      </div>
      <TagAutocomplete key={mode} inputRef={input} tags={tags} allowNew={mode === "add"} selected={selected} onSelect={tag => setSelected(current => [...current, tag])} />
      {selected.length > 0 && <div className="flex flex-wrap gap-1">
        {selected.map(tag => <Button key={tag} size="xs" variant="secondary" aria-label={`Remove ${tag} from this edit`}
          onClick={() => setSelected(current => current.filter(value => value !== tag))}><span className="max-w-56 truncate">{tag}</span><X /></Button>)}
      </div>}
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button disabled={!selected.length} onClick={() => onApply({ [mode]: selected })}>Apply</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function CardSetDueDialog({ count, onClose, onApply }: CardDialogProps & {
  onApply: (date: CardDueDate) => void;
}) {
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const date = parseCardDueDate(text);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} initialFocus={input}>
      <DialogHeader>
        <DialogTitle>Set due date</DialogTitle>
        <DialogDescription>Enter a date (YYYY-MM-DD), days from today, or a range like 3-7. Use 0 for today.</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (date) onApply(date); }}>
        <Input ref={input} aria-label="Due date or day range" placeholder="Date or days from today" value={text} onChange={event => setText(event.target.value)} />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!date}>Set due date{count > 1 && ` for ${count.toLocaleString()} cards`}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function CardForgetDialog({ count, onClose, onConfirm }: CardDialogProps & { onConfirm: () => void }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>Forget {count === 1 ? "card" : `${count.toLocaleString()} cards`}?</DialogTitle>
        <DialogDescription>Return the selection to the new card queue. Review history stays available.</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={onConfirm}>Forget {count === 1 ? "card" : "cards"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
