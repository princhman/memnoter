import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import {
  Check, ChevronDown, Columns3, Flag, Layers, PanelRightOpen, Search, SlidersHorizontal, Tag, X,
} from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import type { CardFlag, TagCount } from "@/lib/card-state";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import { cn } from "@/lib/utils";
import { menuHighlightClass, menuPrimitiveItemClass, surfaceClass } from "../ui/surface";
import { ToolButton } from "../ui/tool-button";
import { CardFlagIcon, CardFlagOptions, CARD_FLAGS, TagAutocomplete } from "./card-actions";
import { CARD_COLUMNS, FILTER_STATES, type CardFilters, type ColumnPreferences } from "./card-browser-state";

function ColumnsMenu({ columns, onChange }: {
  columns: ColumnPreferences;
  onChange: (columns: ColumnPreferences) => void;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="ghost" size="sm" aria-label="Choose columns" />}>
      <Columns3 /><span className="cards-columns-label">Columns</span><ChevronDown className="size-3 text-muted-foreground" />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      {CARD_COLUMNS.filter(({ id }) => id !== "question").map(({ id, label }) => <Menu.CheckboxItem key={id}
        className={cn(menuPrimitiveItemClass, menuHighlightClass)}
        checked={!columns.hidden.includes(id)} onCheckedChange={visible => onChange({
          ...columns, hidden: visible ? columns.hidden.filter(value => value !== id) : [...columns.hidden, id],
        })}>
        <span className="grid size-4 place-items-center"><Menu.CheckboxItemIndicator><Check /></Menu.CheckboxItemIndicator></span>
        {label}
      </Menu.CheckboxItem>)}
      {Object.keys(columns.widths).length > 0 && <DropdownMenuItem onClick={() => onChange({ ...columns, widths: {} })}>Reset column widths</DropdownMenuItem>}
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function CardBrowserToolbar({
  search, text, onSearch, invalid, filters, onFilters, tags, columns, onColumns, details, toggleDetails, canPreview,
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
}) {
  const [tagOpen, setTagOpen] = useState(false);
  const tagInput = useRef<HTMLInputElement>(null);
  const tag = filters.tag;
  const activeFlag = CARD_FLAGS.find(({ flag }) => flag === filters.flag);
  const stateLabel = filters.states.length === 1
    ? FILTER_STATES.find(({ state }) => state === filters.states[0])?.label
    : filters.states.length > 1 ? `State (${filters.states.length})` : "State";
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
      <div className="cards-filters" role="group" aria-label="Card filters">
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant={filters.states.length ? "pressed" : "ghost"} aria-label={`Filter by state: ${stateLabel}`} />}>
            <SlidersHorizontal /><span>{stateLabel}</span><ChevronDown className="size-3 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {filters.states.length > 0 && <DropdownMenuItem onClick={() => onFilters({ ...filters, states: [] })}>All states</DropdownMenuItem>}
            {FILTER_STATES.map(({ state, label }) => <Menu.CheckboxItem key={state} checked={filters.states.includes(state)}
              className={cn(menuPrimitiveItemClass, menuHighlightClass)}
              onCheckedChange={checked => onFilters({
                ...filters, states: checked ? [...filters.states, state] : filters.states.filter(value => value !== state),
              })}>
              <span className="grid size-4 place-items-center"><Menu.CheckboxItemIndicator><Check /></Menu.CheckboxItemIndicator></span>{label}
            </Menu.CheckboxItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button size="sm" variant={activeFlag ? "pressed" : "ghost"} aria-label={`Filter by flag: ${activeFlag?.name ?? "Any flag"}`} />}>
            {activeFlag ? <CardFlagIcon flag={activeFlag.flag} /> : <Flag />}<span>{activeFlag?.name ?? "Flag"}</span><ChevronDown className="size-3 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {activeFlag && <DropdownMenuItem onClick={() => onFilters({ ...filters, flag: undefined })}>Any flag</DropdownMenuItem>}
            <CardFlagOptions value={filters.flag} onSelect={(flag: CardFlag) => onFilters({ ...filters, flag })} />
          </DropdownMenuContent>
        </DropdownMenu>
        <Popover.Root open={tagOpen} onOpenChange={setTagOpen}>
          <Popover.Trigger render={<Button size="sm" variant={tag ? "pressed" : "ghost"} aria-label={`Filter by tag: ${tag ?? "Any tag"}`} />}>
            <Tag /><span className="max-w-24 truncate">{tag ?? "Tag"}</span><ChevronDown className="size-3 text-muted-foreground" />
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner className="z-50" align="start" sideOffset={4}>
              <Popover.Popup initialFocus={tagInput} className={cn(surfaceClass, "grid w-60 gap-1 p-2")}>
                {tag && <Popover.Close render={<Button size="sm" variant="ghost" onClick={() => onFilters({ ...filters, tag: undefined })} />}>Any tag</Popover.Close>}
                <TagAutocomplete label="Filter by tag" includeParents defaultOpen inputRef={tagInput} tags={tags} onSelect={value => {
                  onFilters({ ...filters, tag: value });
                  setTagOpen(false);
                }} />
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>
      <div className="cards-view-tools">
        <ColumnsMenu columns={columns} onChange={onColumns} />
        {!details && <ToolButton label="Show card details" side="bottom" disabled={!canPreview} onClick={toggleDetails}><PanelRightOpen /></ToolButton>}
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
