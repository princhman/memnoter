import { useEffect, useState } from "react";
import { useEditorState, type Editor } from "@tiptap/react";
import { AlignLeft, AlignCenter, AlignRight, Columns3, Rows3, Minus, BetweenHorizontalStart, BetweenHorizontalEnd, BetweenVerticalStart, BetweenVerticalEnd, Merge, Split, Trash2 } from "lucide-react";
import { yUndoPluginKey } from "@tiptap/y-tiptap";
import { Button } from "@/components/ui/button";
import { action, formatKeys } from "@/lib/shortcuts";
import { IconTooltip } from "@/components/icon-tooltip";

// Each "between" icon draws two blocks; the filled one is where the new row
// or column goes (first: above/left, last: below/right).
export const tableActions = [
  ["Merge cells", "mergeCells", <Merge />],
  ["Split cell", "splitCell", <Split />],
  ["Add row above", "addRowBefore", <BetweenHorizontalStart className="table-add-icon" data-new="first" />],
  ["Add row below", "addRowAfter", <BetweenHorizontalEnd className="table-add-icon" data-new="last" />],
  ["Add column left", "addColumnBefore", <BetweenVerticalStart className="table-add-icon" data-new="first" />],
  ["Add column right", "addColumnAfter", <BetweenVerticalEnd className="table-add-icon" data-new="last" />],
  ["Delete row", "deleteRow", <span className="table-delete-icon"><Rows3 /><Minus /></span>],
  ["Delete column", "deleteColumn", <span className="table-delete-icon"><Columns3 /><Minus /></span>],
  ["Delete table", "deleteTable", <Trash2 />],
] as const;

export const tableAlignments = [["left", "Align left", AlignLeft], ["center", "Align center", AlignCenter], ["right", "Align right", AlignRight]] as const;

export function alignTable(editor: Editor, value: typeof tableAlignments[number][0]) {
  const history = yUndoPluginKey.getState(editor.state)?.undoManager;
  history?.stopCapturing();
  const ran = editor.chain().focus().updateAttributes("table", { alignment: value === "left" ? null : value }).run();
  history?.stopCapturing();
  return ran;
}

export function TableBubbleActions({ editor, embedded = false, notesShortcuts = false }: {
  editor: Editor; embedded?: boolean; notesShortcuts?: boolean;
}) {
  const alignment = useEditorState({ editor, selector: ({ editor }) => editor.getAttributes("table").alignment ?? "left" });
  const [fullWidth, setFullWidth] = useState(true);
  useEffect(() => {
    let table: HTMLTableElement | null = null;
    let container: HTMLElement | null = null;
    let frame = 0;
    const measure = () => {
      frame = 0;
      setFullWidth(!table || table.getBoundingClientRect().width >= (container?.clientWidth ?? 0) - 1);
    };
    const observer = new ResizeObserver(() => {
      if (!frame) frame = requestAnimationFrame(measure);
    });
    const trackTable = () => {
      const { $from } = editor.state.selection;
      let selected: HTMLTableElement | null = null;
      for (let depth = $from.depth; depth > 0; depth--) {
        if ($from.node(depth).type.name !== "table") continue;
        const dom = editor.view.nodeDOM($from.before(depth));
        if (dom instanceof HTMLElement) selected = dom.querySelector("table");
        break;
      }
      const parent = selected?.parentElement ?? null;
      if (selected === table && parent === container) return;
      observer.disconnect();
      cancelAnimationFrame(frame);
      table = selected;
      container = parent;
      if (table) observer.observe(table);
      if (container) observer.observe(container);
      measure();
    };
    trackTable();
    editor.on("transaction", trackTable);
    return () => {
      editor.off("transaction", trackTable);
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor]);
  const enabled = useEditorState({ editor, selector: ({ editor }) =>
    tableActions.map(([, command]) => editor.can()[command]()),
  });
  // Clip the first divider on each wrapped row; each group keeps its divider attached.
  return <div className={embedded ? "contents" : "min-w-0 max-w-full overflow-hidden py-1 -my-1"}><div className={embedded ? "table-action-groups contents" : "flex flex-wrap items-center gap-0.5 -ml-[11px]"}>
    <div role="group" aria-label="Table alignment" className="flex items-center gap-0.5">
      <span aria-hidden="true" className="h-4 w-px bg-border mx-1" />
      {tableAlignments.map(([value, label, Icon]) => <IconTooltip key={value} label={label} hint={notesShortcuts ? formatKeys(action(`table.align.${value}`).keys) : undefined}>
        <Button size="icon-sm" variant="ghost" aria-label={label} aria-pressed={alignment === value} disabled={fullWidth} className={alignment === value ? "bg-accent text-accent-foreground" : ""} onClick={() => alignTable(editor, value)}><Icon /></Button>
      </IconTooltip>)}
    </div>
    {[tableActions.slice(0, 2), tableActions.slice(2, 6), tableActions.slice(6)].map((group, groupIndex) => {
      const visible = group.filter(([, command]) => (command !== "mergeCells" && command !== "splitCell") || enabled[tableActions.findIndex(action => action[1] === command)]);
      if (!visible.length) return null;
      return <div key={groupIndex} className="flex items-center gap-0.5">
        <span aria-hidden="true" className="h-4 w-px bg-border mx-1" />
        {visible.map(([label, command, icon]) => <IconTooltip key={command} label={label} hint={notesShortcuts ? formatKeys(action(`table.${command}`).keys) : undefined}>
          <Button size="icon-sm" variant="ghost" aria-label={label}
            disabled={!enabled[tableActions.findIndex(action => action[1] === command)]} onClick={() => editor.chain().focus()[command]().run()}>
            {icon}
          </Button>
        </IconTooltip>)}
      </div>;
    })}</div></div>;
}

export type TableAction = typeof tableActions[number][1];

export function TableActionButtons({ enabled, run }: {
  enabled: (command: TableAction) => boolean;
  run: (command: TableAction) => void;
}) {
  return tableActions.map(([label, command, icon]) => (
    (command === "mergeCells" || command === "splitCell") && !enabled(command) ? null :
    <IconTooltip key={command} label={label}>
      <Button size="icon-sm" variant="ghost" aria-label={label}
        disabled={!enabled(command)} onClick={() => run(command)}>
        {icon}
      </Button>
    </IconTooltip>
  ));
}
