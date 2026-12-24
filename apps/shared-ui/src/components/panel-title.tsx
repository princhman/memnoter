import type { ComponentProps, ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "./ui/button";

/** The line under the panel's tabs: what is shown below, and a way to another. */
export function PanelTitle({ children, ...props }: ComponentProps<typeof Button>) {
  return <Button variant="ghost" size="sm" {...props} className={cn("min-w-0 shrink gap-1", props.className)}>
    <span className="truncate">{children}</span><ChevronDown className="text-muted-foreground" />
  </Button>;
}

export function PanelTitleRow({ children }: { children: ReactNode }) {
  return <div className="flex h-9 shrink-0 items-center bg-background px-1.5">{children}</div>;
}
