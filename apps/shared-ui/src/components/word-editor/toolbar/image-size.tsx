import { useState } from "react";
import type { Node } from "@tiptap/pm/model";
import { expectImageAttrs } from "@stll/folio-core/prosemirror/attrs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export function ImageSizeDialog({
  node,
  onClose,
  onApply,
}: {
  node: Node;
  onClose: () => void;
  onApply: (width: number, height: number) => void;
}) {
  const attrs = expectImageAttrs(node);
  const [width, setWidth] = useState(attrs.width ?? 100);
  const [height, setHeight] = useState(attrs.height ?? 100);
  const valid =
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width <= 10000 && height <= 10000;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Image size</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onApply(width, height);
          }}
        >
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1 text-sm">
              Width (px)
              <Input
                aria-label="Width (px)"
                className="h-8 rounded bg-muted px-2 outline-none focus:bg-accent"
                type="number"
                min="1"
                max="10000"
                value={width}
                onChange={(event) => setWidth(Number(event.target.value))}
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Height (px)
              <Input
                aria-label="Height (px)"
                className="h-8 rounded bg-muted px-2 outline-none focus:bg-accent"
                type="number"
                min="1"
                max="10000"
                value={height}
                onChange={(event) => setHeight(Number(event.target.value))}
              />
            </label>
          </div>
          <DialogFooter className="mt-4">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Apply
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
