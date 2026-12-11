import { Kbd } from "@/components/ui/kbd";
import { formatKeys } from "@/lib/shortcuts";
import { useContext, useRef, type ReactNode, type RefObject } from "react";
import { DocumentEditorFocus as WordFocus } from "../../document-editor-focus";
export { DocumentEditorFocus as WordFocus } from "../../document-editor-focus";
import { CanonicalSessionError } from "@stll/folio-core/canonical/canonicalSession";
import type { DocxEditorRef, EditorMode, DocxEditorProps } from "@stll/folio-react";
import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { ToolButton } from "@/components/ui/tool-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";

export type WordControlsProps = {
  filename: string;
  ready: boolean;
  findNavigation: { hasMatches: boolean; next: () => void; previous: () => void };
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
// A toolbar redraw must not request a canonical snapshot during native IME.
// Keep its last committed model until the composition becomes a document edit.
export function useWordModel(editor: WordControlsProps["editor"]) {
  const model = useRef<ReturnType<NonNullable<ReturnType<DocxEditorRef["getEditor"]>>["getDocument"]>>(null);
  const engine = editor.current?.getEditor();
  if (!engine) model.current = null;
  else if (!editor.current?.getEditorRef()?.getActiveView()?.composing) {
    try { model.current = engine.getDocument(); }
    catch (error) {
      if (!(error instanceof CanonicalSessionError) || error.ground.condition !== "composing") throw error;
    }
  }
  return model.current;
}
export function Menu({
  label,
  children,
  icon,
  disabled,
  width,
  ariaLabel,
  chevronOnly = false,
  chevron = true,
  className = "",
  hint,
}: {
  label: string;
  children: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  width?: number;
  ariaLabel?: string;
  chevronOnly?: boolean;
  chevron?: boolean;
  className?: string;
  hint?: string;
}) {
  const finalFocus = useContext(WordFocus);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        render={
          (icon || chevronOnly) ? <ToolButton label={ariaLabel ?? label} hint={hint} className={`h-7 shrink-0 gap-1 ${chevronOnly ? "w-4 min-w-4 px-0" : chevron ? "w-auto px-1.5" : "w-7"} ${className}`} /> : <Button
            variant="ghost"
            size="sm"
            className={`${chevronOnly ? "h-7 w-4 min-w-4 shrink-0 gap-0 px-0" : "h-7 shrink-0 gap-1 px-1.5"} ${className}`}
            style={width ? { width } : undefined}
            aria-label={ariaLabel ?? label}
          />
        }
      >
        {!chevronOnly && (icon ?? (
          <span className={`min-w-0 flex-1 truncate text-left ${label === "Style" ? "text-muted-foreground" : ""}`}>{label}</span>
        ))}
        {chevron && <ChevronDown className="size-3 shrink-0" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent finalFocus={finalFocus}>{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}
export function MenuItem({
  label,
  action,
  icon: Icon,
  checked,
  disabled,
  style,
  hint,
}: {
  label: string;
  action: () => void;
  icon: LucideIcon;
  checked?: boolean;
  disabled?: boolean;
  style?: React.CSSProperties;
  hint?: string;
}) {
  return (
    <DropdownMenuItem disabled={disabled} onClick={action} style={style} className={checked ? "bg-accent text-accent-foreground" : undefined}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {label}
      {hint && <Kbd className="ml-auto">{formatKeys(hint)}</Kbd>}
    </DropdownMenuItem>
  );
}


export function SubMenu({ label, icon: Icon, value, children }: { label: string; icon: LucideIcon; value?: string; children: ReactNode }) {
  const finalFocus = useContext(WordFocus);
  return <MenuPrimitive.SubmenuRoot>
    <MenuPrimitive.SubmenuTrigger render={<DropdownMenuItem closeOnClick={false} />}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {label}
      {value && <span className="ml-auto pl-6 text-xs text-muted-foreground">{value}</span>}
      <ChevronRight className={value ? "size-3" : "ml-auto size-3"} />
    </MenuPrimitive.SubmenuTrigger>
    <DropdownMenuContent side="right" finalFocus={finalFocus}>{children}</DropdownMenuContent>
  </MenuPrimitive.SubmenuRoot>;
}
