import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import {
  Check, CircleDashed, Flag, Layers, ListFilter, PanelRightClose, PanelRightOpen, Search, SlidersHorizontal, Tag, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { TagCount } from "@/lib/card-state";
import { Button } from "../ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import { cn } from "@/lib/utils";
import { menuHighlightClass, menuPrimitiveItemClass, surfaceClass } from "../ui/surface";
import { IconTooltip } from "../ui/icon-tooltip";
import { ToolButton } from "../ui/tool-button";
import { CardFlagIcon, CARD_FLAGS } from "./card-actions";
import { CARD_COLUMNS, FILTER_STATES, type CardFilters, type ColumnPreferences } from "./card-browser-state";

// Which columns show, as chips that are lit when shown.
function DisplayMenu({ columns, onChange }: {
  columns: ColumnPreferences;
  onChange: (columns: ColumnPreferences) => void;
}) {
  return <Popover.Root>
    <IconTooltip label="Display" side="bottom">
      <Popover.Trigger render={<Button variant="ghost" size="icon-sm" aria-label="Display" />}><SlidersHorizontal /></Popover.Trigger>
    </IconTooltip>
    <Popover.Portal>
      <Popover.Positioner className="z-50" align="start" sideOffset={4}>
        <Popover.Popup className={cn(surfaceClass, "grid w-72 gap-2 p-3")}>
          <p className="text-xs font-medium text-muted-foreground">Columns</p>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Columns">
            {CARD_COLUMNS.filter(({ id }) => id !== "question").map(({ id, label }) => {
              const shown = !columns.hidden.includes(id);
              return <Button key={id} size="xs" variant={shown ? "secondary" : "ghost"} aria-pressed={shown}
                className={cn("rounded-md", !shown && "text-muted-foreground")}
                onClick={() => onChange({ ...columns, hidden: shown ? [...columns.hidden, id] : columns.hidden.filter(value => value !== id) })}>
                {label}
              </Button>;
            })}
          </div>
          {Object.keys(columns.widths).length > 0 && <Button size="sm" variant="ghost" className="-mx-1.5 justify-start"
            onClick={() => onChange({ ...columns, widths: {} })}>Reset column widths</Button>}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  </Popover.Root>;
}

function CheckItem({ checked, onCheckedChange, children }: { checked: boolean; onCheckedChange: () => void; children: ReactNode }) {
  return <Menu.CheckboxItem className={cn(menuPrimitiveItemClass, menuHighlightClass)} checked={checked} onCheckedChange={onCheckedChange}>
    {children}
    <span className="ml-auto grid size-4 shrink-0 place-items-center"><Menu.CheckboxItemIndicator><Check /></Menu.CheckboxItemIndicator></span>
  </Menu.CheckboxItem>;
}

// Tags with the parents they nest under, which match their children too.
function tagEntries(tags: readonly TagCount[]) {
  const known = new Set<string>();
  for (const { tag } of tags) {
    const parts = tag.split("::");
    while (parts.length) { known.add(parts.join("::")); parts.pop(); }
  }
  return [...known].sort((a, b) => a.localeCompare(b));
}

// One menu for every filter: a field to find a value, then a submenu per kind.
// Its button names the one filter in use, or counts them when there are more.
function FilterMenu({ filters, onFilters, tags }: {
  filters: CardFilters;
  onFilters: (filters: CardFilters) => void;
  tags: readonly TagCount[];
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) { setQuery(""); return; }
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  const activeFlag = CARD_FLAGS.find(({ flag }) => flag === filters.flag);
  const names = [
    ...filters.states.map(state => FILTER_STATES.find(item => item.state === state)?.label ?? ""),
    ...activeFlag ? [activeFlag.name] : [],
    ...filters.tag ? [filters.tag] : [],
  ];
  const label = names.length === 1 ? names[0] : names.length > 1 ? `Filters (${names.length})` : "Filter";
  const allTags = useMemo(() => tagEntries(tags), [tags]);

  const toggleState = (state: CardFilters["states"][number]) => onFilters({ ...filters,
    states: filters.states.includes(state) ? filters.states.filter(value => value !== state) : [...filters.states, state] });
  const stateItems = (only?: string) => FILTER_STATES.filter(({ label }) => !only || label.toLowerCase().includes(only)).map(({ state, label }) =>
    <CheckItem key={state} checked={filters.states.includes(state)} onCheckedChange={() => toggleState(state)}>
      {only && <span className="text-muted-foreground">State:</span>}{label}
    </CheckItem>);
  const flagItems = (only?: string) => CARD_FLAGS.filter(({ name }) => !only || name.toLowerCase().includes(only)).map(({ flag, name }) =>
    <CheckItem key={flag} checked={filters.flag === flag} onCheckedChange={() => onFilters({ ...filters, flag: filters.flag === flag ? undefined : flag })}>
      {only && <span className="text-muted-foreground">Flag:</span>}<CardFlagIcon flag={flag} />{name}
    </CheckItem>);
  const tagItems = (only?: string) => allTags.filter(tag => !only || tag.toLowerCase().includes(only)).slice(0, 100).map(tag =>
    <CheckItem key={tag} checked={filters.tag === tag} onCheckedChange={() => onFilters({ ...filters, tag: filters.tag === tag ? undefined : tag })}>
      {only && <span className="text-muted-foreground">Tag:</span>}<span className="truncate">{tag}</span>
    </CheckItem>);
  const typed = query.trim().toLowerCase();
  const found = typed ? [...stateItems(typed), ...flagItems(typed), ...tagItems(typed)] : [];

  return <DropdownMenu open={open} onOpenChange={setOpen}>
    <IconTooltip label={names.length ? `Filter: ${names.join(", ")}` : "Filter"} side="bottom">
      <DropdownMenuTrigger render={<Button size="icon-sm" variant={names.length ? "pressed" : "ghost"} aria-label={`Filter cards: ${label}`} />}>
        <ListFilter />
      </DropdownMenuTrigger>
    </IconTooltip>
    <DropdownMenuContent className="w-56">
      <input ref={field} value={query} placeholder="Add filter…" aria-label="Find a filter"
        className="mb-1 w-full border-b border-border bg-transparent px-2 pt-1 pb-2 text-sm outline-none placeholder:text-muted-foreground"
        onChange={event => setQuery(event.target.value)}
        // Typing goes to the field, not the menu's type-ahead.
        onKeyDown={event => { if (event.key.length === 1 || event.key === "Backspace" || event.key === "Delete") event.stopPropagation(); }} />
      {typed ? (found.length ? found : <p className="px-2 py-1.5 text-sm text-muted-foreground">No matching filter</p>) : <>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><CircleDashed />State</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>{stateItems()}</DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><Flag />Flag</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>{flagItems()}</DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={!allTags.length}><Tag />Tag</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="max-h-80 overflow-y-auto">{tagItems()}</DropdownMenuSubContent>
        </DropdownMenuSub>
      </>}
      {names.length > 0 && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onFilters({ ...filters, states: [], flag: undefined, tag: undefined })}><X />Clear filters</DropdownMenuItem>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function CardBrowserToolbar({
  search, text, onSearch, invalid, filters, onFilters, tags, columns, onColumns, details, toggleDetails, canPreview, actions,
}: {
  search: RefObject<HTMLInputElement | null>;
  text: string;
  onSearch: (text: string) => void;
  invalid?: string;
  filters: CardFilters;
  onFilters: (filters: CardFilters) => void;
  tags: readonly TagCount[];
  columns: ColumnPreferences;
  onColumns: (columns: ColumnPreferences) => void;
  details: boolean;
  toggleDetails: () => void;
  canPreview: boolean;
  // Actions on the selected cards, shown at the right.
  actions?: ReactNode;
}) {
  return <div className="cards-tools">
    <div className="cards-controls">
      <div className="cards-search">
        <Search aria-hidden="true" />
        <Input ref={search} placeholder="Search cards" aria-label="Search cards" value={text}
          aria-describedby={invalid ? "card-search-hint" : undefined}
          onChange={event => onSearch(event.target.value)} />
        {text ? <ToolButton size="icon-xs" label="Clear search" onClick={() => { onSearch(""); search.current?.focus(); }}><X /></ToolButton>
          : <span aria-hidden="true" className="cards-search-key">/</span>}
      </div>
      <div className="cards-view-group">
        <FilterMenu filters={filters} onFilters={onFilters} tags={tags} />
        <DisplayMenu columns={columns} onChange={onColumns} />
      </div>
      {/* What acts on the selected cards, then how the list is shown. */}
      <div className="cards-view-tools">
        {actions}
        {actions && <span aria-hidden="true" className="h-4 w-px bg-border" />}
        <div className="cards-view-group">
          <ToolButton label={details ? "Hide card details" : "Show card details"} side="bottom" pressed={details}
            disabled={!details && !canPreview} onClick={toggleDetails}>{details ? <PanelRightClose /> : <PanelRightOpen />}</ToolButton>
        </div>
      </div>
    </div>
    <div className="cards-search-hint" id="card-search-hint" aria-live="polite">
      {invalid && <>Ignored search term <span>“{invalid}”</span></>}
    </div>
  </div>;
}

export function NoCards({ action, onAction }: { action: string; onAction: () => void }) {
  return <div className="cards-empty">
    <Layers aria-hidden="true" />
    <p>No flashcards yet</p>
    <Button variant="secondary" size="sm" onClick={onAction}>{action}</Button>
  </div>;
}
