import { columnVisibilityFeature, rowSortingFeature, tableFeatures, useTable, type ColumnDef, type ColumnVisibilityState } from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowUp, Archive, CirclePause } from "lucide-react";
import { memo, useMemo, type CSSProperties, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { BrowseCard, BrowseCardSort } from "@/lib/card-state";
import { CARD_COLUMNS, HEADER_HEIGHT, ROW_HEIGHT, type ColumnPreferences } from "./card-browser-state";
import { CompactCardFace, browseShortDate, browseDifficulty, browseInterval, cardStateLabel } from "./card-preview";
import { CardFlagIcon, CARD_FLAGS } from "./card-actions";

type Column = typeof CARD_COLUMNS[number];
const cellClass = (column: Column) => column.numeric ? "cards-cell cards-number" : "cards-cell";

function CellValue({ card, id, showState, showFlag, now }: {
  card: BrowseCard; id: BrowseCardSort; showState: boolean; showFlag: boolean; now: number;
}) {
  const state = cardStateLabel(card, now);
  switch (id) {
    case "question":
      return <div className="cards-question-cell">
        {!showFlag && !!card.metadata.flag && <span className="cards-flag-mini" aria-label={`${CARD_FLAGS[card.metadata.flag].name} flag`}><CardFlagIcon flag={card.metadata.flag} />{card.metadata.flag}</span>}
        {!showState && state === "Suspended" && <CirclePause className="size-3.5 shrink-0" aria-label="Suspended" />}
        {!showState && state === "Buried" && <Archive className="size-3.5 shrink-0" aria-label="Buried" />}
        <span className="cards-line"><CompactCardFace payload={card.front} /></span>
      </div>;
    case "answer": return <CompactCardFace payload={card.back} />;
    case "module": return card.moduleName || "Untitled module";
    case "state": return <span className="cards-row-state">
      {state === "Suspended" && <CirclePause aria-hidden="true" />}
      {state === "Buried" && <Archive aria-hidden="true" />}
      {state}
    </span>;
    case "due": return card.state || card.metadata.dueOverride ? browseShortDate(card.dueAt, now) : "";
    case "interval": return browseInterval(card.scheduledDays);
    case "lapses": return card.lapses;
    case "reviews": return card.reps;
    case "difficulty": return browseDifficulty(card.difficulty);
    case "tags": return card.metadata.tags.join(", ");
    case "flag": return card.metadata.flag > 0 ? <span className="cards-row-state"><CardFlagIcon flag={card.metadata.flag} />{CARD_FLAGS[card.metadata.flag].name}</span> : null;
    case "created": return browseShortDate(card.createdAt, now);
  }
}

const CardCells = memo(function CardCells({ card, columns, now }: {
  card: BrowseCard; columns: readonly Column[]; now: number;
}) {
  const showState = columns.some(column => column.id === "state");
  const showFlag = columns.some(column => column.id === "flag");
  return columns.map(column => <div key={column.id} role="gridcell" className={cellClass(column)} data-column={column.id}>
    <CellValue card={card} id={column.id} showState={showState} showFlag={showFlag} now={now} />
  </div>);
});

// Table holds the column model: which columns show, in what order, and the sort.
// Rows come from the core a window at a time, so it never sorts or filters them.
const features = tableFeatures({ columnVisibilityFeature, rowSortingFeature });
type Row = { id: string };
const columnDefs: ColumnDef<typeof features, Row>[] = CARD_COLUMNS.map(column => ({ id: column.id, header: column.label, enableHiding: column.id !== "question" }));
const getRowId = (row: Row) => row.id;
// Rows drawn beyond the visible ones, so a quick scroll does not show blanks.
const OVERSCAN = 12;

export function cardGridRowId(id: string) {
  return `cards-row-${id}`;
}

export function CardGrid({
  scroll, columns: shown, preferences, compact, ids, cards, focused, selected, sort, descending, now,
  onSort, onResize, onScroll, onKey, onSelect, onOpen, pending,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  columns: readonly Column[];
  preferences: ColumnPreferences;
  compact: boolean;
  ids: readonly string[];
  cards: ReadonlyMap<string, BrowseCard>;
  focused?: string;
  selected: ReadonlySet<string>;
  sort: BrowseCardSort;
  descending: boolean;
  now: number;
  onSort: (column: BrowseCardSort) => void;
  onResize: (column: BrowseCardSort, width: number, commit: boolean) => void;
  onScroll: (top: number, left: number) => void;
  onKey: (event: KeyboardEvent<HTMLDivElement>) => void;
  onSelect: (index: number, event: MouseEvent, context?: boolean) => void;
  onOpen: (id: string) => void;
  pending: boolean;
}) {
  function startResize(event: ReactPointerEvent<HTMLDivElement>, column: Column) {
    if (event.button !== 0) return;
    event.preventDefault();
    const grip = event.currentTarget;
    const currentWidth = grip.parentElement?.getBoundingClientRect().width ?? column.width;
    const start = event.clientX;
    const resize = (move: PointerEvent) => onResize(column.id, currentWidth + move.clientX - start, false);
    const finish = (up: PointerEvent) => {
      if (up.type !== "pointercancel") onResize(column.id, currentWidth + up.clientX - start, true);
      else onResize(column.id, currentWidth, true);
      grip.removeEventListener("pointermove", resize);
      grip.removeEventListener("pointerup", finish);
      grip.removeEventListener("pointercancel", finish);
      delete grip.dataset.resizing;
    };
    grip.dataset.resizing = "";
    grip.setPointerCapture(event.pointerId);
    grip.addEventListener("pointermove", resize);
    grip.addEventListener("pointerup", finish);
    grip.addEventListener("pointercancel", finish);
  }

  const data = useMemo(() => ids.map(id => ({ id })), [ids]);
  const columnVisibility = useMemo<ColumnVisibilityState>(() =>
    Object.fromEntries(CARD_COLUMNS.map(column => [column.id, shown.some(item => item.id === column.id)])), [shown]);
  const sorting = useMemo(() => [{ id: sort, desc: descending }], [sort, descending]);
  const table = useTable({
    features, columns: columnDefs, data, getRowId, manualSorting: true,
    state: { columnVisibility, sorting },
  });
  const rows = table.getRowModel().rows;
  const columns = table.getVisibleLeafColumns().map(column => CARD_COLUMNS.find(item => item.id === column.id)!);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: index => rows[index].id,
    // Rows start below the sticky heading.
    scrollMargin: HEADER_HEIGHT,
    overscan: OVERSCAN,
  });

  const widths = columns.map(column => preferences.widths[column.id] ?? (compact && column.primary ? column.width - 35 : column.width));
  const innerWidth = widths.reduce((sum, width) => sum + width, 0);
  const template = columns.map((column, index) => {
    const width = widths[index];
    return column.primary && preferences.widths[column.id] === undefined ? `minmax(${width}px,1fr)` : `${width}px`;
  }).join(" ");
  const canGrow = columns.some(column => column.primary && preferences.widths[column.id] === undefined);
  const style = {
    "--cards-template": canGrow ? template : `${template} minmax(0,1fr)`,
    "--cards-width": `${innerWidth}px`,
    "--cards-row-height": `${ROW_HEIGHT}px`,
    "--cards-header-height": `${HEADER_HEIGHT}px`,
  } as CSSProperties;

  const items = rowVirtualizer.getVirtualItems();
  const focusedDrawn = !!focused && items.some(item => rows[item.index]?.id === focused);
  return <div className="cards-grid app-scroll-container" ref={scroll} role="grid" aria-label="Flashcards" aria-multiselectable
    aria-rowcount={ids.length + 1} aria-colcount={columns.length}
    aria-activedescendant={focusedDrawn ? cardGridRowId(focused) : undefined}
    aria-busy={pending} tabIndex={0} style={style} onKeyDown={onKey}
    onScroll={event => onScroll(event.currentTarget.scrollTop, event.currentTarget.scrollLeft)}>
    <div role="row" aria-rowindex={1} className="cards-grid-heading">
      {table.getHeaderGroups()[0].headers.map(header => {
        const column = columns.find(item => item.id === header.column.id)!;
        const sorted = header.column.getIsSorted();
        return <div role="columnheader" key={header.id} className={cellClass(column)}
        aria-sort={sorted === "desc" ? "descending" : sorted === "asc" ? "ascending" : "none"}>
        <button type="button" onClick={() => onSort(column.id)}>
          {column.label}{sorted && (sorted === "desc" ? <ArrowDown /> : <ArrowUp />)}
        </button>
        <div className="cards-grip" role="separator" aria-orientation="vertical" aria-label={`Resize ${column.label}`}
          tabIndex={0} onPointerDown={event => startResize(event, column)}
          onKeyDown={event => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            onResize(column.id, (event.currentTarget.parentElement?.getBoundingClientRect().width ?? column.width) + (event.key === "ArrowRight" ? 16 : -16), true);
          }} />
      </div>;
      })}
    </div>
    <div className="cards-grid-body" role="rowgroup" style={{ height: rowVirtualizer.getTotalSize() }}>
      {items.map(item => {
        const index = item.index;
        const id = rows[index].id;
        const card = cards.get(id);
        return <div role="row" id={cardGridRowId(id)} className="cards-grid-row" key={id} aria-rowindex={index + 2}
          aria-selected={selected.has(id)} data-card-row={id} data-loaded={!!card} data-focused={focused === id}
          style={{ top: item.start - HEADER_HEIGHT }} onClick={event => onSelect(index, event)}
          onDoubleClick={() => onOpen(id)} onContextMenuCapture={event => onSelect(index, event, true)}>
          {card && <CardCells card={card} columns={columns} now={now} />}
        </div>;
      })}
    </div>
  </div>;
}
