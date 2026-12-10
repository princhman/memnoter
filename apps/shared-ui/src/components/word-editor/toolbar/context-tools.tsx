import { Suspense, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Command, Selection } from "@tiptap/pm/state";
import * as commands from "@stll/folio-core/prosemirror";
import { paintedStartSelector } from "@stll/folio-core/utils/paintedPositions";
import { expectTableAttrs } from "@stll/folio-core/prosemirror/attrs";
import { applyImageWrapType } from "@stll/folio-core/prosemirror/commands/image";
import { TablePropertiesDialog } from "@stll/folio-react/dialogs";
import {
  Rows3,
  Columns3,
  Rows2,
  Columns2,
  Merge,
  Split,
  PaintBucket,
  Palette,
  Square,
  MoreHorizontal,
  WrapText,
  TextCursorInput,
  Replace,
  Scaling,
} from "lucide-react";
import { ToolButton } from "@/components/ui/tool-button";
import { Menu, MenuItem, type WordControlsProps } from "./shared";
import { ColourPicker } from "./pickers";

export function ContextTools({
  editor,
  selection,
  disabled,
  run,
  onImageProperties,
  onReplaceImage,
  onImageSize,
}: Pick<WordControlsProps, "editor" | "selection" | "disabled"> & {
  run: (command: Command) => void;
  onImageProperties: () => void;
  onReplaceImage: () => void;
  onImageSize: () => void;
}) {
  const state = editor.current?.getEditor()?.getState();
  const table = state ? commands.getTableContext(state) : null;
  const image = state?.selection.$from.nodeAfter?.type.name === "image" ? state.selection.from : null;
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [properties, setProperties] = useState(false);
  const tableSelection = useRef<Selection | null>(null);
  const tableProperties = useRef<ReturnType<typeof expectTableAttrs> | undefined>(undefined);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!table?.isInTable && image === null) {
      setPosition(null);
      return;
    }
    const host = editor.current?.getEditorRef()?.getActiveView()?.dom.closest(".word-editor");
    if (!host) return;
    const update = () => {
      const start = image ?? table?.tablePos;
      const target =
        start === undefined ? null : host.querySelector<HTMLElement>(`.layout-page ${paintedStartSelector(start)}`);
      const bounds = target?.getBoundingClientRect();
      if (!bounds || bounds.bottom < 68 || bounds.top > innerHeight) {
        setPosition(null);
        return;
      }
      const hostBounds = host.getBoundingClientRect();
      const width = bar.current?.offsetWidth ?? 290;
      setPosition({
        left: Math.min(innerWidth - width - 8, Math.max(hostBounds.left + 8, bounds.left)),
        top: bounds.bottom + 44 < innerHeight ? bounds.bottom + 6 : Math.max(hostBounds.top + 68, bounds.top - 40),
      });
    };
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    };
    schedule();
    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    const stop = editor.current?.onLayoutChange(schedule);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      stop?.();
    };
  }, [editor, selection, table?.tablePos, table?.isInTable, image]);
  const item = (label: string, action: () => void) => (
    <MenuItem key={label} label={label} action={action} disabled={disabled} />
  );
  const tool = (label: string, icon: React.ReactNode, command: Command, unavailable = false) => (
    <ToolButton
      className="size-7"
      key={label}
      label={label}
      disabled={disabled || unavailable}
      onClick={() => run(command)}
    >
      {icon}
    </ToolButton>
  );
  return (
    <>
      {position &&
        createPortal(
          <div
            ref={bar}
            role="toolbar"
            aria-label={image !== null ? "Image editing" : "Table editing"}
            className="fixed z-30 flex items-center gap-0.5 rounded-lg bg-background p-1 shadow-md"
            style={position}
            onMouseDown={(event) => event.preventDefault()}
          >
            {image === null ? (
              <>
                {tool("Add row below", <Rows3 />, commands.singletonManager.requireCommand("addRowBelow")())}
                {tool("Add column right", <Columns3 />, commands.singletonManager.requireCommand("addColumnRight")())}
                {tool("Delete row", <Rows2 />, commands.singletonManager.requireCommand("deleteRow")())}
                {tool("Delete column", <Columns2 />, commands.singletonManager.requireCommand("deleteColumn")())}
                {tool(
                  "Merge cells",
                  <Merge />,
                  commands.singletonManager.requireCommand("mergeCells")(),
                  !table?.hasMultiCellSelection,
                )}
                {tool(
                  "Split cell",
                  <Split />,
                  commands.singletonManager.requireCommand("splitCell")(),
                  !table?.canSplitCell,
                )}
                <ColourPicker
                  label="Cell shading"
                  icon={<PaintBucket className="size-4" />}
                  colour={table?.cellBackgroundColor}
                  disabled={disabled}
                  none="None"
                  onChange={(value) => run(commands.setCellFillColor(value))}
                />
                <ColourPicker
                  label="Border colour"
                  none="Automatic"
                  icon={<Palette className="size-4" />}
                  disabled={disabled}
                  onChange={(value) => run(commands.setTableBorderColor(value ?? "000000"))}
                />
                <Menu label="Table borders" disabled={disabled} icon={<Square className="size-4" />}>
                  {item("All borders", () =>
                    run(commands.setTableBorders("all", { style: "single", size: 4, color: { rgb: "000000" } })),
                  )}
                  {item("Outside borders", () => run(commands.setTableBorders("outside")))}
                  {item("Inside borders", () => run(commands.setTableBorders("inside")))}
                  {item("Remove borders", () => run(commands.setTableBorderPreset("none")))}
                </Menu>
                <Menu label="More table options" disabled={disabled} icon={<MoreHorizontal className="size-4" />}>
                  {item("Add row above", () => run(commands.singletonManager.requireCommand("addRowAbove")()))}
                  {item("Add column left", () => run(commands.singletonManager.requireCommand("addColumnLeft")()))}
                  {item("Distribute columns", () => run(commands.distributeColumns()))}
                  {item("Fit columns to content", () => run(commands.autoFitContents()))}
                  {item("Repeat header row", () => run(commands.toggleHeaderRow()))}
                  {item("Table properties", () => {
                    tableSelection.current = editor.current?.getEditorRef()?.getActiveView()?.state.selection ?? null;
                    tableProperties.current = table?.table ? expectTableAttrs(table.table) : undefined;
                    setProperties(true);
                  })}
                  {item("Delete table", () => run(commands.singletonManager.requireCommand("deleteTable")()))}
                </Menu>
              </>
            ) : (
              <>
                <Menu label="Image wrapping" icon={<WrapText className="size-4" />} disabled={disabled}>
                  {[
                    { label: "In line", value: "inline" },
                    { label: "Wrap text", value: "square" },
                    { label: "Top and bottom", value: "topAndBottom" },
                    { label: "Behind text", value: "behind" },
                    { label: "In front of text", value: "inFront" },
                  ].map((wrap) =>
                    item(wrap.label, () => {
                      const view = editor.current?.getEditorRef()?.getActiveView();
                      if (view) {
                        applyImageWrapType(view, image, wrap.value);
                        view.focus();
                      }
                    }),
                  )}
                </Menu>
                <ToolButton
                  className="size-7"
                  label="Alt text and borders"
                  disabled={disabled}
                  onClick={onImageProperties}
                >
                  <TextCursorInput />
                </ToolButton>
                <ToolButton className="size-7" label="Replace image" disabled={disabled} onClick={onReplaceImage}>
                  <Replace />
                </ToolButton>
                <ToolButton className="size-7" label="Image size" disabled={disabled} onClick={onImageSize}>
                  <Scaling />
                </ToolButton>
              </>
            )}
          </div>,
          document.body,
        )}
      <Suspense fallback={null}>
        {properties && (
          <TablePropertiesDialog
            isOpen
            currentProps={tableProperties.current}
            onClose={() => setProperties(false)}
            onApply={(value) => {
              const view = editor.current?.getEditorRef()?.getActiveView();
              if (view && tableSelection.current) view.dispatch(view.state.tr.setSelection(tableSelection.current));
              run(commands.setTableProperties(value));
              setProperties(false);
            }}
          />
        )}
      </Suspense>
    </>
  );
}
