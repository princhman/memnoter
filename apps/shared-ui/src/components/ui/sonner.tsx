import type { CSSProperties } from "react";
import { Toaster as Sonner } from "sonner";
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "lucide-react";
import { useDarkTheme } from "@/hooks/use-dark-theme";
import { cn } from "@/lib/utils";
import { buttonVariants } from "./button";

const margin = 16;
const offset = {
  right: margin,
  left: margin,
  bottom: `calc(${margin}px + var(--toast-bottom-bar, 0px) + var(--native-bottom-inset, 0px))`,
};

// Follow the app's own dark class. Both entry points share the same position.
const Toaster = () => {
  const dark = useDarkTheme();
  return (
    <Sonner
      theme={dark ? "dark" : "light"}
      position="bottom-right"
      offset={offset}
      mobileOffset={offset}
      className="toaster group"
      toastOptions={{ classNames: {
        actionButton: cn(buttonVariants({ variant: "secondary", size: "sm", className: "min-h-7" })),
        cancelButton: cn(buttonVariants({ variant: "ghost", size: "sm", className: "min-h-7" })),
      } }}
      icons={{
        success: <CircleCheckIcon className="size-4" />,
        info: <InfoIcon className="size-4" />,
        warning: <TriangleAlertIcon className="size-4" />,
        error: <OctagonXIcon className="size-4" />,
        loading: <Loader2Icon className="size-4 animate-spin" />,
      }}
      style={{
        fontFamily: "var(--font-sans)",
        "--normal-bg": "var(--popover)",
        "--normal-text": "var(--popover-foreground)",
        "--normal-border": "var(--border)",
        "--border-radius": "var(--radius)",
      } as CSSProperties}
    />
  );
};

// Review and Cards each reserve the height of their bottom controls.
export function reserveToastBottomBar(bar: HTMLDivElement | null) {
  if (!bar) return;
  const root = bar.ownerDocument.documentElement;
  const update = () => root.style.setProperty("--toast-bottom-bar", `${bar.getBoundingClientRect().height}px`);
  update();
  const observer = new ResizeObserver(update);
  observer.observe(bar, { box: "border-box" });
  return () => {
    observer.disconnect();
    root.style.removeProperty("--toast-bottom-bar");
  };
}

export { Toaster };
