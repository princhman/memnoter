import { cn } from "@/lib/utils";
import { navigateColours } from "./colour-navigation";
import { useContext, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { menuRowClass, surfaceClass } from "@/components/ui/surface";
import { ToolButton } from "@/components/ui/tool-button";
import { DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "@/components/ui/dropdown-menu";
import { DocumentEditorFocus as WordFocus } from "./document-editor-focus";

export function Picker({
  label,
  icon,
  disabled,
  children,
  anchor,
  onOpenChange,
}: {
  label: string;
  anchor?: HTMLElement | null;
  icon: ReactNode;
  disabled: boolean;
  children: (close: () => void) => ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const focus = useContext(WordFocus);
  const changeOpen = (value: boolean) => { setOpen(value); onOpenChange?.(value); };
  return (
    <Popover.Root open={open} onOpenChange={changeOpen}>
      <Popover.Trigger
        disabled={disabled}
        render={<ToolButton label={label} className="size-7 shrink-0" />}
      >
        {icon}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner sideOffset={4} align="start" anchor={anchor ?? undefined} className="z-50">
          <Popover.Popup finalFocus={focus} className={`${surfaceClass} max-h-(--available-height) max-w-(--available-width) overflow-auto p-1 outline-none`}>
            {children(() => changeOpen(false))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
export const colourSwatchClass = "colour-swatch size-5 max-w-full rounded-sm shadow-sm inset-ring inset-ring-foreground/15 outline-none hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary focus-visible:aria-pressed:ring-primary aria-pressed:ring-2 aria-pressed:ring-foreground aria-pressed:ring-offset-1 aria-pressed:ring-offset-popover";

const palette = [
  "000000",
  "434343",
  "666666",
  "999999",
  "B7B7B7",
  "CCCCCC",
  "D9D9D9",
  "EFEFEF",
  "F3F3F3",
  "FFFFFF",
  "980000",
  "FF0000",
  "FF9900",
  "FFFF00",
  "00FF00",
  "00FFFF",
  "4A86E8",
  "0000FF",
  "9900FF",
  "FF00FF",
  "E6B8AF",
  "F4CCCC",
  "FCE5CD",
  "FFF2CC",
  "D9EAD3",
  "D0E0E3",
  "C9DAF8",
  "CFE2F3",
  "D9D2E9",
  "EAD1DC",
  "DD7E6B",
  "EA9999",
  "F9CB9C",
  "FFE599",
  "B6D7A8",
  "A2C4C9",
  "A4C2F4",
  "9FC5E8",
  "B4A7D6",
  "D5A6BD",
  "CC4125",
  "E06666",
  "F6B26B",
  "FFD966",
  "93C47D",
  "76A5AF",
  "6D9EEB",
  "6FA8DC",
  "8E7CC3",
  "C27BA0",
  "A61C00",
  "CC0000",
  "E69138",
  "F1C232",
  "6AA84F",
  "45818E",
  "3C78D8",
  "3D85C6",
  "674EA7",
  "A64D79",
];
const highlights = [
  "000000",
  "00008B",
  "0000FF",
  "006400",
  "008080",
  "00FF00",
  "00FFFF",
  "800080",
  "808000",
  "808080",
  "8B0000",
  "C0C0C0",
  "FF0000",
  "FF00FF",
  "FFFF00",
  "FFFFFF",
];
export function ColourPicker({
  label,
  className,
  icon,
  colour,
  disabled,
  onChange,
  none,
  highlight = false,
  submenu = false,
  beforePalette,
  afterPalette,
  onOpenChange,
}: {
  label: string;
  className?: string;
  icon: ReactNode;
  colour?: string;
  disabled: boolean;
  onChange: (value: string | null) => void;
  none: string;
  highlight?: boolean;
  submenu?: boolean;
  beforePalette?: (close: () => void) => ReactNode;
  afterPalette?: (close: () => void) => ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const content = (close: () => void) => (
        <div onKeyDown={navigateColours} className={`w-60 max-w-full [&>.grid]:grid-cols-[repeat(auto-fit,minmax(1.25rem,1fr))] ${className ?? ""}`}>
          {beforePalette?.(close)}
          <button
            type="button"
            className={cn(menuRowClass, "mb-2 whitespace-normal text-left")}
            onClick={() => {
              onChange(null);
              close();
            }}
          >
            {none}
          </button>
          <div className="grid grid-cols-10 gap-1">
            {(highlight ? highlights : palette).map((value) => (
              <button
                key={value}
                type="button"
                aria-label={`#${value}`}
                title={`#${value}`}
                aria-pressed={colour?.toUpperCase() === value}
                className={colourSwatchClass}
                style={{ backgroundColor: `#${value}` }}
                onClick={() => {
                  onChange(value);
                  close();
                }}
              />
            ))}
          </div>
          {!highlight && (
            <label className="mt-3 flex flex-wrap items-center justify-between gap-1 whitespace-normal text-sm">
              Custom colour
              <input
                type="color"
                aria-label={`Custom ${label.toLowerCase()}`}
                value={`#${colour && /^[\da-f]{6}$/i.test(colour) ? colour : "000000"}`}
                onChange={(event) => {
                  onChange(event.target.value.slice(1));
                }}
              />
            </label>
          )}
          {afterPalette?.(close)}
        </div>
  );
  if (submenu) return <DropdownMenuSub open={open} onOpenChange={setOpen}><DropdownMenuSubTrigger disabled={disabled}>{icon}{label}</DropdownMenuSubTrigger><DropdownMenuSubContent>{content(() => setOpen(false))}</DropdownMenuSubContent></DropdownMenuSub>;
  const indicator = (
    <span className="relative flex size-5 items-center justify-center">
      {icon}
      <span
        className="absolute inset-x-0 bottom-0 h-0.5 rounded ring-1 ring-foreground/15" // lint-allow: surface-outline, white and black swatch contrast
        style={{ background: colour ? `#${colour}` : "currentColor" }}
      />
    </span>
  );
  return <Picker label={label} disabled={disabled} onOpenChange={onOpenChange} icon={indicator}>{content}</Picker>;
}
export function TablePicker({
  disabled,
  insert,
  icon,
}: {
  disabled: boolean;
  insert: (rows: number, columns: number) => void;
  icon: ReactNode;
}) {
  return <Picker label="Table" icon={icon} disabled={disabled}>
    {close => <TableGrid insert={(rows, columns) => { insert(rows, columns); close(); }} />}
  </Picker>;
}
export function TableGrid({insert}: {insert:(rows:number,columns:number)=>void}) {
  const [size, setSize] = useState({ rows: 1, columns: 1 });
  return (
        <div>
          <p className="mb-2 text-xs text-muted-foreground">
            {size.columns} × {size.rows} table
          </p>
          <div className="grid grid-cols-10 gap-1">
            {Array.from({ length: 80 }, (_, index) => {
              const rows = Math.floor(index / 10) + 1;
              const columns = (index % 10) + 1;
              return (
                <button
                  type="button"
                  key={index}
                  aria-label={`Insert ${columns} by ${rows} table`}
                  className={`size-5 max-w-full rounded-sm inset-ring inset-ring-foreground/10 ${rows <= size.rows && columns <= size.columns ? "bg-primary/40" : "bg-muted"}`}
                  onMouseEnter={() => setSize({ rows, columns })}
                  onFocus={() => setSize({ rows, columns })}
                  onClick={() => {
                    insert(rows, columns);
                  }}
                />
              );
            })}
          </div>
        </div>
  );
}
