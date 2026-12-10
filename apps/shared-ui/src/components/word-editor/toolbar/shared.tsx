import { createContext, useContext, type ReactNode, type RefObject } from "react";
import type { DocxEditorRef, EditorMode, DocxEditorProps } from "@stll/folio-react";
import { ChevronDown, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

export type WordControlsProps = {
  filename: string;
  editor: RefObject<DocxEditorRef | null>;
  selection: Parameters<NonNullable<DocxEditorProps["onSelectionChange"]>>[0];
  canUndo: boolean;
  canRedo: boolean;
  mode: EditorMode;
  setMode: (mode: EditorMode) => void;
  disabled: boolean;
  outline: boolean;
  setOutline: (value: boolean) => void;
  ruler: boolean;
  setRuler: (value: boolean) => void;
  comments: boolean;
  setComments: (value: boolean) => void;
  onZoom: (zoom: number) => void;
  zoom: number;
  onFitWidth: () => void;
  fitWidth: boolean;
  onComment: () => void;
  onDownload: () => Promise<void>;
  onPrint: () => void;
};
export const WordFocus = createContext<() => HTMLElement | false>(() => false);
export function Menu({
  label,
  children,
  icon,
  disabled,
  width,
  ariaLabel,
  chevronOnly = false,
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  width?: number;
  ariaLabel?: string;
  chevronOnly?: boolean;
}) {
  const finalFocus = useContext(WordFocus);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          <Button
            variant="ghost"
            size="sm"
            className={chevronOnly ? "h-7 w-4 min-w-4 shrink-0 gap-0 px-0" : "h-7 shrink-0 gap-1 px-1"}
            style={width ? { width } : undefined}
            aria-label={ariaLabel ?? label}
          />
        }
      >
        {!chevronOnly && (icon ?? (
          <span className={`min-w-0 flex-1 truncate text-left ${label === "Style" ? "text-muted-foreground" : ""}`}>{label}</span>
        ))}
        <ChevronDown className="size-3 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent finalFocus={finalFocus}>{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
export function MenuItem({
  label,
  action,
  checked,
  disabled,
  style,
}: {
  label: string;
  action: () => void;
  checked?: boolean;
  disabled?: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <DropdownMenuItem disabled={disabled} onClick={action} style={style}>
      {label}
      {checked && <Check className="ml-auto size-3.5" />}
    </DropdownMenuItem>
  );
}
