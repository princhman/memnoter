import { Files, FileText } from "lucide-react";
import { useState } from "react";
import type { ComponentProps } from "react";
import type { PageSetupDialog as FolioPageSetup } from "@stll/folio-react/dialogs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Menu, MenuItem } from "./shared";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function PageSetupDialog({ currentProps, onClose, onApply, scope, onScopeChange, multiSection }: ComponentProps<typeof FolioPageSetup> & { scope: "all" | "section"; multiSection: boolean; onScopeChange: (scope: "all" | "section") => void }) {
  const inches = new Intl.Locale(navigator.language).region === "US";
  const unit = inches ? "in" : "cm";
  const factor = inches ? 1440 : 1440 / 2.54;
  const fields = [
    ["pageWidth", "Width", 11906],
    ["pageHeight", "Height", 16838],
    ["marginTop", "Top margin", 1440],
    ["marginBottom", "Bottom margin", 1440],
    ["marginLeft", "Left margin", 1440],
    ["marginRight", "Right margin", 1440],
  ] as const;
  const [values, setValues] = useState(() =>
    Object.fromEntries(
      fields.map(([key, , fallback]) => [key, ((currentProps?.[key] ?? fallback) / factor).toFixed(2)]),
    ),
  );
  const valid =
    fields.every(
      ([key]) => Number.isFinite(Number(values[key])) && Number(values[key]) >= (key.startsWith("page") ? 1 : 0),
    ) &&
    Number(values.marginLeft) + Number(values.marginRight) < Number(values.pageWidth) &&
    Number(values.marginTop) + Number(values.marginBottom) < Number(values.pageHeight);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Page setup</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            onApply(Object.fromEntries(fields.map(([key]) => [key, Math.round(Number(values[key]) * factor)])));
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            {fields.map(([key, label]) => (
              <label key={key} className="flex flex-col gap-1 text-sm">
                {label} ({unit})
                <Input
                  aria-label={`${label} (${unit})`}
                  className="h-8 rounded-md bg-muted px-2 outline-none focus:bg-accent"
                  type="number"
                  step="0.01"
                  min={key.startsWith("page") ? 1 : 0}
                  value={values[key]}
                  onChange={(event) => setValues((previous) => ({ ...previous, [key]: event.target.value }))}
                />
              </label>
            ))}
          </div>
          {multiSection && <div className="mt-3 flex items-center justify-between text-sm">
            Apply to
            <Menu ariaLabel="Apply to" label={scope === "all" ? "Whole document" : "This section"}>
              <MenuItem label="Whole document" icon={Files} checked={scope === "all"} action={() => onScopeChange("all")} />
              <MenuItem label="This section" icon={FileText} checked={scope === "section"} action={() => onScopeChange("section")} />
            </Menu>
          </div>}
          <DialogFooter className="mt-4">
            <Button variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={!valid} type="submit">
              Apply
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
