// shadcn's InputGroup, cut to the message box: a filled field instead of an
// outlined one, with the message on top and a row of controls below.
import * as React from "react"
import { cn } from "@/lib/utils"
import { Button } from "./button"

function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="input-group" role="group"
    className={cn("flex w-full min-w-0 flex-col rounded-2xl bg-muted transition-shadow has-[[data-slot=input-group-control][data-tabbed]:focus]:ring-2 has-[[data-slot=input-group-control][data-tabbed]:focus]:ring-ring/60", className)} {...props} />
}

function InputGroupAddon({ className, align = "block-end", ...props }: React.ComponentProps<"div"> & { align?: "block-start" | "block-end" }) {
  return <div data-slot="input-group-addon" data-align={align}
    className={cn("flex w-full min-w-0 items-center gap-1 px-2", align === "block-start" ? "flex-wrap pt-2" : "pt-1 pb-2", className)} {...props} />
}

function InputGroupButton({ className, size = "sm", variant = "ghost", ...props }: React.ComponentProps<typeof Button>) {
  return <Button type="button" size={size} variant={variant} className={cn("rounded-full", className)} {...props} />
}

export { InputGroup, InputGroupAddon, InputGroupButton }
