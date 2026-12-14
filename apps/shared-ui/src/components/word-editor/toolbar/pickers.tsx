import { useState, type ComponentProps } from "react";
import { IS_IOS } from "@/lib/platform";
import { Button } from "@/components/ui/button";
import { Picker, TablePicker as GridTablePicker } from "../../document-pickers";

export { Picker, ColourPicker, TableGrid } from "../../document-pickers";

export function TablePicker(props: ComponentProps<typeof GridTablePicker>) {
  if (!IS_IOS) return <GridTablePicker {...props} />;
  return <Picker label="Table" icon={props.icon} disabled={props.disabled}>
    {close => <TableDimensions insert={(rows, columns) => { props.insert(rows, columns); close(); }} />}
  </Picker>;
}

function TableDimensions({ insert }: Pick<ComponentProps<typeof GridTablePicker>, "insert">) {
  const [rows, setRows] = useState(3);
  const [columns, setColumns] = useState(3);
  return <form className="grid grid-cols-2 gap-2 p-2" onSubmit={event => {
    event.preventDefault();
    insert(rows, columns);
  }}>
    {([
      { label: "Rows", size: rows, setSize: setRows, limit: 8 },
      { label: "Columns", size: columns, setSize: setColumns, limit: 10 },
    ]).map(({ label, size, setSize, limit }) => <label key={label} className="flex flex-col gap-1 text-sm">
      {label}
      <select aria-label={label} className="h-11 min-w-20 rounded-md bg-muted px-2 text-base" value={size} onChange={event => setSize(Number(event.target.value))}>
        {Array.from({ length: limit }, (_, index) => <option key={index + 1}>{index + 1}</option>)}
      </select>
    </label>)}
    <Button type="submit" className="col-span-2 h-11">Insert table</Button>
  </form>;
}
