import { settingsCopy } from "./settings-copy";
import { MUTATIONS } from "@/lib/write-lifecycle";
import { restoreBackup } from "@/lib/sync/manager";
import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { call as invoke } from "../../lib/backend.ts";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { saveStatusStore } from "@/lib/saves";

import { useBackupNow, type Backup } from "@/lib/backups";

const formatTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

const RestoreBackup = ({
  backup,
  onOpenChange,
}: {
  backup: Backup | null;
  onOpenChange: (open: boolean) => void;
}) => {
  const pending = useSelector(saveStatusStore, (state) => state.pending);
  const mutation = useMutation({
    mutationKey: [MUTATIONS.restoreBackup],
    mutationFn: restoreBackup,
    // Every cache and open document belongs to the replaced data.
    onSuccess: () => window.location.reload(),
  });

  return (
    <Dialog
      open={backup !== null}
      onOpenChange={(nextOpen) => {
        if (mutation.isPending) return;
        mutation.reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent showCloseButton={!mutation.isPending}>
        <DialogHeader>
          <DialogTitle>Restore backup?</DialogTitle>
          <DialogDescription>
            All notes and images will be replaced with the backup from{" "}
            {backup && formatTime(backup.created_at)}. The current state is
            backed up first, so you can restore it again from this list.
            {pending > 0 &&
              " Pending edits must be saved before restoring."}
          </DialogDescription>
        </DialogHeader>
        {mutation.isError && (
          <p role="alert" className="text-sm text-destructive">
            {String(mutation.error)}
          </p>
        )}
        <DialogFooter>
          <DialogClose
            render={
              <Button variant="outline" disabled={mutation.isPending}>
                Cancel
              </Button>
            }
          />
          <Button
            variant="destructive"
            disabled={mutation.isPending}
            onClick={() => backup && mutation.mutate(backup.id)}
          >
            {mutation.isPending ? "Restoring..." : "Restore"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const BackupsSection = () => {
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const { data: backups, isPending, error } = useQuery({
    queryKey: ["backups"],
    queryFn: () => invoke<Backup[]>("list_backups"),
  });
  const backupNow = useBackupNow();

  const latest = backups?.[0];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={settingsCopy.backups.id} className="font-medium">{settingsCopy.backups.label}</h2>
          <p className="text-sm text-muted-foreground">
            {latest
              ? `Last backup: ${formatTime(latest.created_at)}.`
              : !isPending && "No backups yet."}{" "}
            {settingsCopy.backups.description}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          id={settingsCopy.backupNow.id}
          disabled={backupNow.isPending}
          onClick={() => backupNow.mutate()}
        >
          {backupNow.isPending ? "Backing up..." : settingsCopy.backupNow.label}
        </Button>
      </div>

      {backupNow.isError && (
        <p role="alert" className="text-sm text-destructive">
          {String(backupNow.error)}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {String(error)}
        </p>
      )}

      {backups && backups.length > 0 && (
        <ul className="divide-y rounded-lg bg-muted/50">
          {backups.map((backup) => (
            <li
              key={backup.id}
              className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3 text-sm"
            >
              <span>{formatTime(backup.created_at)}</span>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setRestoring(backup)}
              >
                Restore…
              </Button>
            </li>
          ))}
        </ul>
      )}

      <RestoreBackup
        backup={restoring}
        onOpenChange={(open) => !open && setRestoring(null)}
      />
    </section>
  );
};

export default BackupsSection;
