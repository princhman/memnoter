import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

export const Tabs = TabsPrimitive.Root;

/** A segmented row; arrow keys move to a tab and select it. */
export function TabsList({ className, ...props }: TabsPrimitive.List.Props) {
  return <TabsPrimitive.List activateOnFocus className={cn("flex items-center gap-0.5", className)} {...props} />;
}

export function TabsTab({ className, ...props }: TabsPrimitive.Tab.Props) {
  return <TabsPrimitive.Tab className={cn("relative flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm font-medium text-muted-foreground outline-none select-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 data-active:bg-muted data-active:text-foreground [&>svg]:size-4 [&>svg]:shrink-0", className)} {...props} />;
}
