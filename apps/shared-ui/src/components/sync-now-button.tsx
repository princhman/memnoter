import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { CloudAlert, Loader2, RefreshCw } from "lucide-react";
import { IconTooltip } from "@/components/icon-tooltip";
import { Button } from "@/components/ui/button";
import { syncDownloadLabel, syncNow, syncStatusStore } from "@/lib/sync/manager";

const lastSyncedFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function SyncNowButton() {
  const status = useSelector(syncStatusStore, (status) => status);
  const { account, state, error, lastSyncedAt, signOutFailed } = status;
  const [starting, setStarting] = useState(false);
  if (!account || signOutFailed) return null;

  const downloading = syncDownloadLabel(status);
  const busy = starting || state === "connecting" || state === "syncing" || downloading !== null;
  let label = "Sync now";
  if (busy) label = downloading ?? "Syncing…";
  else if (error) label = `Sync failed. Try again (${error})`;
  else if (lastSyncedAt !== null) label = `Last synced ${lastSyncedFormat.format(lastSyncedAt)}`;

  async function start() {
    if (busy) return;
    setStarting(true);
    try {
      await syncNow();
    } finally {
      setStarting(false);
    }
  }

  return (
    <IconTooltip label={label} side="top">
      <Button
        variant="ghost"
        size="icon-sm"
        className="text-muted-foreground"
        aria-label={busy ? "Syncing…" : error ? "Retry sync" : "Sync now"}
        aria-busy={busy}
        aria-disabled={busy}
        onClick={start}
      >
        {busy ? <Loader2 className="motion-safe:animate-spin" /> : error ? <CloudAlert className="text-destructive" /> : <RefreshCw />}
      </Button>
    </IconTooltip>
  );
}
