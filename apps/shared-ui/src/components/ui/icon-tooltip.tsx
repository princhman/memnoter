import { Kbd } from "@/components/ui/kbd";
import { useRef, type ReactElement, type ReactNode, type RefObject } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

// A tooltip naming an icon-only button, with its shortcut if it has one. The
// button still needs its own aria-label. File rows also use it for their details.
export function IconTooltip({
  label,
  hint,
  side,
  children,
  container,
  disabled = false,
}: {
  label: ReactNode;
  disabled?: boolean;
  hint?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
  container?: HTMLElement | RefObject<HTMLElement | null> | null;
}) {
  const actions = useRef<{ close: () => void; unmount: () => void } | null>(null);
  return (
    <Tooltip disabled={disabled} actionsRef={actions} onOpenChange={(_open, details) => {
      if (details.reason === "escape-key") {
        // Let Escape also close the containing menu or native dialog.
        details.cancel();
        details.allowPropagation();
        actions.current?.close();
      }
    }}>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} container={container}>
        {hint ? (
          <span className="inline-flex items-center gap-2">
            <strong className="font-medium">{label}</strong>
            <Kbd>{hint}</Kbd>
          </span>
        ) : (
          label
        )}
      </TooltipContent>
    </Tooltip>
  );
}
