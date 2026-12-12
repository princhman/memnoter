import type { FolioUIComponents } from "@stll/folio-react";
import { Dialog, DialogContent, DialogTitle, DialogClose } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";

export const folioComponents: Partial<FolioUIComponents> = {
  Dialog: {
    Root: Dialog,
    Portal: ({ children }) => <>{children}</>,
    Backdrop: () => null,
    Popup: ({ children }) => <DialogContent className="word-folio-dialog sm:max-w-lg">{children}</DialogContent>,
    Title: ({ children }) => <DialogTitle>{typeof children === "string" ? children.charAt(0) + children.slice(1).toLowerCase() : children}</DialogTitle>,
    Close: DialogClose,
  },
  Input: ({ size, nativeInput: _nativeInput, ref, ...props }) => <Input {...props} ref={element => {
    if (typeof ref === "function") { const cleanup = ref(element); if (typeof cleanup === "function") return () => { cleanup(); }; }
    else if (ref) ref.current = element;
  }} size={typeof size === "number" ? size : undefined} />,
  Button: props => <Button variant={props.variant} size="sm" disabled={props.disabled || props["aria-disabled"]} onClick={props.onClick} onMouseDown={props.onMouseDown} onKeyDown={props.onKeyDown} aria-label={props["aria-label"]} aria-pressed={props["aria-pressed"]} className={props.className}>{props.children}</Button>,
};
