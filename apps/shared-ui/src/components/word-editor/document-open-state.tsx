import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { isNativeHost } from "@/lib/backend";
import { Button } from "../ui/button";

// Keep the owning pane's header and navigation outside the loading surface.
export function DocumentOpenState({ message, waiting, retry, moduleId, showBack, children }: {
  message: string;
  waiting?: boolean;
  retry?: () => void;
  moduleId: string | null;
  showBack: boolean;
  children?: ReactNode;
}) {
  const navigate = useNavigate();
  return <div className="absolute inset-0 z-10 flex overflow-y-auto bg-muted p-4 text-center text-sm text-muted-foreground"
    role={waiting ? "status" : "alert"}>
    <div className="m-auto flex w-full min-w-0 max-w-sm flex-col items-center gap-3">
      <p className="max-w-full [overflow-wrap:anywhere]">{message}</p>
      {children}
      <div className="flex flex-wrap items-center justify-center gap-2 empty:hidden">
        {retry && <Button size="sm" variant="ghost" onClick={retry}>Try again</Button>}
        {showBack && (moduleId || !isNativeHost()) && <Button size="sm" variant="ghost" onClick={() => {
          if (moduleId) void navigate({ to: "/$moduleId", params: { moduleId } });
          else void navigate({ to: "/files" });
        }}>{moduleId ? "Back to notes" : "Back to files"}</Button>}
      </div>
    </div>
  </div>;
}
