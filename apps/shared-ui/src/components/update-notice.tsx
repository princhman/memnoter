import { useEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { updateRequiredStore } from "@/lib/update-required";
import { capabilities } from "@/lib/backend";
import { checkForUpdates, restartToUpdate, updateStore } from "@/lib/updater";

export function UpdateNotice() {
  const required = useSelector(updateRequiredStore, state => state);
  const status = useSelector(updateStore, state => state);
  const available = status.state === "available" ? status.version : null;
  const [offeredVersion, setOfferedVersion] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const requiredShown = useRef(false);
  const optionalShown = useRef(false);
  useEffect(() => {
    if (!capabilities.updates) return;
    if (required) {
      if (requiredShown.current) return;
      requiredShown.current = true;
      setOpen(true);
    } else if (available && !requiredShown.current && !optionalShown.current) {
      try {
        if (`v${available}` === localStorage.getItem("memnoter-dismissed-release")) return;
        const now = Date.now();
        const lastShown = Number(localStorage.getItem("memnoter-release-popup-shown") ?? 0);
        if (now - lastShown < 86_400_000) return;
        localStorage.setItem("memnoter-release-popup-shown", String(now));
        optionalShown.current = true;
        setOfferedVersion(available);
        setOpen(true);
      } catch { /* Without durable throttling, keep optional notices quiet. */ }
    }
  }, [required, available]);
  // The toolbar clears its transient status after ten seconds. A withdrawn
  // offer must stay withdrawn until the user checks again or closes the dialog.
  const [checkedEmpty, setCheckedEmpty] = useState(false);
  useEffect(() => {
    if (status.state !== "idle") setCheckedEmpty(status.state === "up-to-date");
  }, [status.state]);
  const unavailable = status.state === "up-to-date" || (status.state === "idle" && checkedEmpty);
  const busy = status.state === "checking" || status.state === "downloading";
  const ready = status.state === "ready";
  const dismiss = () => {
    if (!required && offeredVersion && !unavailable) {
      try { localStorage.setItem("memnoter-dismissed-release", `v${offeredVersion}`); } catch { /* Dismiss for this launch. */ }
    }
    setOpen(false);
  };
  const update = () => {
    if (ready) {
      dismiss();
      restartToUpdate();
    } else {
      void checkForUpdates({ manual: true });
    }
  };
  const action = status.state === "downloading"
    ? status.progress === null ? "Downloading…" : `Downloading (${Math.round(status.progress * 100)}%)`
    : status.state === "checking" ? "Checking…"
    : ready ? "Restart Memnoter"
    : unavailable ? "Check again" : status.state === "error" ? "Try again" : "Download update";

  return <Dialog open={open} onOpenChange={next => { if (!next) dismiss(); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={false}>
      <DialogHeader>
        <DialogTitle className="leading-snug">{ready ? "Update installed" : required ? "Memnoter needs an update to keep syncing" : unavailable ? "No update available" : "Update available"}</DialogTitle>
        <DialogDescription>{ready
          ? `Restart Memnoter to use version ${status.version}.`
          : required ? "Your notes are still available on this device. Update Memnoter to resume syncing."
          : unavailable ? "You can keep using this version of Memnoter."
          : "A newer version of Memnoter is available."}</DialogDescription>
        {status.state === "error" && <p role="alert" className="max-h-[25dvh] overflow-y-auto overscroll-contain text-sm wrap-anywhere text-destructive">{status.message}</p>}
        {required && unavailable && <p role="status" className="text-sm">There’s no newer version available for this installation.</p>}
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" onClick={dismiss}>{unavailable ? "Close" : "Later"}</Button>
        <Button className="h-auto min-h-8 max-w-full whitespace-normal tabular-nums disabled:opacity-80 sm:min-w-44" disabled={busy} onClick={update}>{action}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
