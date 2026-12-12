export const surfaceClass = "rounded-lg floating-surface bg-popover text-popover-foreground shadow-md";

export const menuItemClass = "flex items-center gap-1.5 rounded-md px-1.5 py-1 text-sm whitespace-nowrap [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4";

export const menuRowClass = `${menuItemClass} w-full text-left outline-hidden enabled:hover:bg-accent enabled:hover:text-accent-foreground focus-visible:bg-accent focus-visible:text-accent-foreground disabled:pointer-events-none disabled:opacity-50`;

export const MENU_PANEL_OVERLAP = 3;

export const menuSurfaceClass = `${surfaceClass} w-max p-1 whitespace-nowrap`;

export const menuPopupClass = `${menuSurfaceClass} z-50 max-h-(--available-height) min-w-[min(8rem,var(--available-width))] max-w-(--available-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=inline-end]:slide-in-from-left-2 data-[side=inline-start]:slide-in-from-right-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95`;

export const menuPrimitiveItemClass = `${menuItemClass} relative cursor-default outline-hidden select-none data-inset:pl-7 data-disabled:pointer-events-none data-disabled:opacity-50`;

export const menuHighlightClass = "focus:bg-accent focus:text-accent-foreground focus:[&_svg]:text-accent-foreground data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:[&_svg]:text-accent-foreground";

export const menuDestructiveClass = "text-destructive [&_svg]:text-destructive focus:bg-destructive/10 data-highlighted:bg-destructive/10 dark:focus:bg-destructive/20 dark:data-highlighted:bg-destructive/20";

export const menuSeparatorClass = "-mx-1 my-1 h-px bg-border";
