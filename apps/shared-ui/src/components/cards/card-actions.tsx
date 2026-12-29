import { Combobox } from "@base-ui/react/combobox";
import {
  BookMinus, Archive, ArchiveRestore, CalendarDays, CirclePause, CirclePlay, Download, Ellipsis, Flag, Info, Pencil,
  Play, Plus, RotateCcw, Tag, X,
} from "lucide-react";
import { useMemo, useRef, useState, type RefObject } from "react";
import { exportCardsLabel } from "@/lib/card-export";
import { CARD_FLAGS } from "@/lib/card-flags";
import { REVIEW_CARD_KEYS } from "@/lib/review-keys";
import type { CardFlag, TagCount } from "@/lib/card-state";
import { formatKeys } from "@/lib/shortcuts";
import { parseCardDueDate, type CardDueDate } from "@/lib/card-due-date";
import { cn } from "@/lib/utils";
import { IconTooltip } from "../ui/icon-tooltip";
import { Kbd } from "../ui/kbd";
import { Button } from "../ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "../ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import { menuHighlightClass, menuPopupClass, menuPrimitiveItemClass } from "../ui/surface";
import "./card-actions.css";

export { CARD_FLAGS };
export function CardFlagIcon({ flag }: { flag: CardFlag }) {
  return <Flag className={cn("card-flag", flag !== 0 && "fill-current")} data-flag={flag} aria-hidden="true" />;
}

// The keys a screen binds to these actions, to show beside them.
export type CardActionKeys = { suspend: string; bury: string; flag: (flag: CardFlag) => string };

function ActionKey({ keys }: { keys?: string }) {
  return keys ? <Kbd className="ml-auto" aria-hidden="true">{formatKeys(keys)}</Kbd> : null;
}

export function CardFlagOptions({ value, onSelect, keys }: {
  value?: CardFlag;
  onSelect: (flag: CardFlag) => void;
  keys?: CardActionKeys["flag"];
}) {
  return <DropdownMenuRadioGroup value={value === undefined ? "" : String(value)} onValueChange={flag => onSelect(Number(flag) as CardFlag)}>
    {CARD_FLAGS.map(({ flag, name }) => <DropdownMenuRadioItem value={String(flag)} closeOnClick key={flag}
      onClick={() => { if (value === flag) onSelect(flag); }}>
      <CardFlagIcon flag={flag} />{name}{keys && flag !== 0 && <ActionKey keys={keys(flag)} />}
    </DropdownMenuRadioItem>)}
  </DropdownMenuRadioGroup>;
}

export function CardFlagPicker({ value, onSelect, disabled, finalFocus, tooltip }: {
  value?: CardFlag;
  onSelect: (flag: CardFlag) => void;
  disabled?: boolean;
  finalFocus?: React.ComponentProps<typeof DropdownMenuContent>["finalFocus"];
  // Draws the flag alone, named by this tooltip.
  tooltip?: string;
}) {
  const trigger = tooltip
    ? <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" disabled={disabled} aria-label="Flag" />}><CardFlagIcon flag={value ?? 0} /></DropdownMenuTrigger>
    : <DropdownMenuTrigger render={<Button variant="ghost" size="sm" disabled={disabled} />}><CardFlagIcon flag={value ?? 0} />Flag</DropdownMenuTrigger>;
  return <DropdownMenu>
    {tooltip ? <IconTooltip label={tooltip} side="bottom">{trigger}</IconTooltip> : trigger}
    <DropdownMenuContent finalFocus={finalFocus}><CardFlagOptions value={value} onSelect={onSelect} keys={REVIEW_CARD_KEYS.flag} /></DropdownMenuContent>
  </DropdownMenu>;
}

export type CardAction =
  | "suspend" | "unsuspend" | "bury" | "unbury"
  | "tags" | "due" | "forget" | "study" | "edit";

export type CardActionsMenuProps = {
  onRemove?: () => void;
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
  onInfo?: () => void;
  keys?: CardActionKeys;
};

// Context menus and dropdowns use the same Base UI menu primitives.
export function CardActionMenuItems({
  onRemove, onAction, onFlag, onExport, flag, canSuspend = true, canUnsuspend = true, canBury = true,
  canUnbury = true, canStudy = true, canEdit = false, include = "all", onInfo, keys,
}: CardActionsMenuProps) {
  return <>
    {include === "all" && canStudy && <DropdownMenuItem onClick={() => onAction("study")}><Play />Study selection</DropdownMenuItem>}
    {canEdit && <DropdownMenuItem onClick={() => onAction("edit")}><Pencil />Edit in note</DropdownMenuItem>}
    {onInfo && <DropdownMenuItem onClick={onInfo}><Info />Card info</DropdownMenuItem>}
    {onExport && <DropdownMenuItem onClick={onExport}><Download />{exportCardsLabel}</DropdownMenuItem>}
    {((include === "all" && canStudy) || canEdit || onInfo || onExport) && <DropdownMenuSeparator />}
    {include === "all" && <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><Flag />Flag</DropdownMenuSubTrigger>
        <DropdownMenuSubContent><CardFlagOptions value={flag} onSelect={onFlag} keys={keys?.flag} /></DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onClick={() => onAction("tags")}><Tag />Edit tags…</DropdownMenuItem>
      <DropdownMenuSeparator />
    </>}
    {canSuspend && <DropdownMenuItem onClick={() => onAction("suspend")}><CirclePause />Suspend<ActionKey keys={keys?.suspend} /></DropdownMenuItem>}
    {canUnsuspend && <DropdownMenuItem onClick={() => onAction("unsuspend")}><CirclePlay />Unsuspend<ActionKey keys={canSuspend ? undefined : keys?.suspend} /></DropdownMenuItem>}
    {canBury && <DropdownMenuItem onClick={() => onAction("bury")}><Archive />Bury until tomorrow<ActionKey keys={keys?.bury} /></DropdownMenuItem>}
    {canUnbury && <DropdownMenuItem onClick={() => onAction("unbury")}><ArchiveRestore />Unbury<ActionKey keys={canBury ? undefined : keys?.bury} /></DropdownMenuItem>}
    <DropdownMenuItem onClick={() => onAction("due")}><CalendarDays />Set due date…</DropdownMenuItem>
    <DropdownMenuSeparator />
    <DropdownMenuItem onClick={() => onAction("forget")}><RotateCcw />Forget…</DropdownMenuItem>
    {onRemove && <DropdownMenuItem onClick={onRemove}><BookMinus />Remove flashcard…</DropdownMenuItem>}
  </>;
}

export function CardActionsMenu({ disabled, tooltip, size = "icon-sm", className, finalFocus, ...props }: CardActionsMenuProps & {
  disabled?: boolean;
  tooltip?: string;
  size?: "icon-xs" | "icon-sm";
  className?: string;
  // Where focus goes when the menu closes, if not back to its button.
  finalFocus?: React.ComponentProps<typeof DropdownMenuContent>["finalFocus"];
}) {
  const trigger = <DropdownMenuTrigger render={<Button variant="ghost" size={size} className={className} aria-label="More card actions" disabled={disabled} />}>
    <Ellipsis />
  </DropdownMenuTrigger>;
  return <DropdownMenu>
    {tooltip ? <IconTooltip label={tooltip} side="bottom">{trigger}</IconTooltip> : trigger}
    <DropdownMenuContent align="end" finalFocus={finalFocus}><CardActionMenuItems {...props} /></DropdownMenuContent>
  </DropdownMenu>;
}

function tagKey(name: string) {
  return name.normalize("NFKC").trim().toLowerCase();
}

export function TagAutocomplete({ tags, onSelect, allowNew = false, includeParents = false, label = "Tag name", selected = [], inputRef, defaultOpen = false }: {
  tags: readonly TagCount[];
  onSelect: (tag: string) => void;
  allowNew?: boolean;
  includeParents?: boolean;
  label?: string;
  selected?: readonly string[];
  inputRef?: RefObject<HTMLInputElement | null>;
  // Lists the tags at once, where picking one is all the popup is for.
  defaultOpen?: boolean;
}) {
  const [value, setValue] = useState("");
  const [open, setOpen] = useState(defaultOpen);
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

export function CardTagEditor({ count, tags, current, onClose, onApply }: CardDialogProps & {
  tags: readonly TagCount[];
  // The tags of the only card edited, to show and to offer for removal.
  current?: readonly string[];
  onApply: (changes: TagChanges) => void;
}) {
  const [mode, setMode] = useState<"add" | "remove">("add");
  const [selected, setSelected] = useState<string[]>([]);
  const input = useRef<HTMLInputElement>(null);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent showCloseButton={false} initialFocus={input}>
      <DialogHeader>
        <DialogTitle>Edit tags</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">{current
          ? current.length ? `This card has: ${current.join(", ")}` : "This card has no tags yet"
          : `${count.toLocaleString()} ${count === 1 ? "card" : "cards"} selected`}</DialogDescription>
      </DialogHeader>
      <div className="flex gap-1" role="group" aria-label="Tag action">
        <Button size="sm" variant={mode === "add" ? "pressed" : "ghost"} aria-pressed={mode === "add"} onClick={() => { setMode("add"); setSelected([]); }}>Add tags</Button>
        <Button size="sm" variant={mode === "remove" ? "pressed" : "ghost"} aria-pressed={mode === "remove"} onClick={() => { setMode("remove"); setSelected([]); }}>Remove tags</Button>
      </div>
      <TagAutocomplete key={mode} inputRef={input} allowNew={mode === "add"} selected={selected} onSelect={tag => setSelected(current => [...current, tag])}
        tags={current && mode === "remove" ? current.map(tag => ({ tag, count: 1 })) : tags} />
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
        <DialogDescription>Return {count === 1 ? "this card" : "the selection"} to the new card queue. Review history stays available.</DialogDescription>
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button onClick={onConfirm}>Forget {count === 1 ? "card" : "cards"}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

export function RemoveFlashcardDialog({ card, onClose, onRemoved }: {
  card: { id: string; moduleId: string };
  onClose: () => void;
  onRemoved: () => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    setSaving(true);
    try {
      const { removeFlashcard } = await import("@/lib/remove-flashcard");
      await removeFlashcard(card);
      await onRemoved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove the flashcard.");
      setSaving(false);
    }
  };
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent showCloseButton={false}>
      <DialogHeader>
        <DialogTitle>Remove flashcard?</DialogTitle>
        <DialogDescription>This removes all flashcards made from the same block, table or image. Your note keeps its content and formatting.</DialogDescription>
      </DialogHeader>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        <Button disabled={saving} onClick={remove}>Remove flashcard</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
