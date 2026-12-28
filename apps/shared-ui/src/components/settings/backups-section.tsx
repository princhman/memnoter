import { settingsCopy } from "./settings-copy";
import { MUTATIONS } from "@/lib/write-lifecycle";
import { restoreBackup } from "@/lib/sync/manager";
import { useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { call as invoke, isWebHost } from "../../lib/backend.ts";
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
import { restoreWebBackup } from "@/lib/web-core/client";

import { useBackupNow, type Backup } from "@/lib/backups";

const formatTime = (ms: number) =>
  new Date(ms).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "medium",
  });

type RestoreSource = { backup: Backup } | { file: File };

const RestoreBackup = ({
  source,
  onOpenChange,
}: {
  source: RestoreSource | null;
  onOpenChange: (open: boolean) => void;
}) => {
  const pending = useSelector(saveStatusStore, (state) => state.pending);
  const file = source && "file" in source ? source.file : null;
  const mutation = useMutation({
    mutationKey: [MUTATIONS.restoreBackup],
    mutationFn: (source: RestoreSource) => restoreBackup("file" in source ? () => restoreWebBackup(source.file) : source.backup.id),
    // Every cache and open document belongs to the replaced data.
    onSuccess: () => window.location.reload(),
  });

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(nextOpen) => {
        if (mutation.isPending) return;
        mutation.reset();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" showCloseButton={!mutation.isPending && !file}>
        <DialogHeader>
          <DialogTitle>Restore backup?</DialogTitle>
          <DialogDescription>
            {file ? (
              <>Your notes, flashcards and files will be replaced with the contents of <strong className="break-all">{file.name}</strong>. Memnoter saves a recovery snapshot in this browser first. To undo the restore, select Restore… next to the newest snapshot in Backups.</>
            ) : (
              <>All notes and images will be replaced with the backup from {source && "backup" in source && formatTime(source.backup.created_at)}. The current state is backed up first, so you can restore it again from this list.</>
            )}
          </DialogDescription>
        </DialogHeader>
        {pending > 0 && (
          <p role="status" className="text-sm font-medium">Pending edits must be saved before restoring.</p>
        )}
        {mutation.isError && (
          <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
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
            onClick={() => source && mutation.mutate(source)}
          >
            {mutation.isPending ? "Restoring…" : "Restore"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

const BackupsSection = () => {
  const [restoring, setRestoring] = useState<RestoreSource | null>(null);
  const [exportWarning, setExportWarning] = useState({ open: false, missingFiles: 0 });
  const fileInput = useRef<HTMLInputElement>(null);
  const { data: backups, isSuccess, error } = useQuery({
    queryKey: ["backups"],
    queryFn: () => invoke<Backup[]>("list_backups"),
  });
  const backupNow = useBackupNow();
  const web = isWebHost();
  const latest = backups?.[0];
  const heading = web ? settingsCopy.webBackups : settingsCopy.backups;
  const action = web ? settingsCopy.exportBackup : settingsCopy.backupNow;
  const closeExportWarning = () => setExportWarning(warning => ({ ...warning, open: false }));
  const backupButton = (
    <Button variant="outline" size="sm" id={action.id} disabled={backupNow.isPending}
      onClick={() => backupNow.mutate(false, {
        onSuccess: result => {
          if (result && "missingFiles" in result) setExportWarning({ open: true, missingFiles: result.missingFiles });
        },
      })}>
      {backupNow.isPending ? (web ? "Exporting…" : "Backing up...") : action.label}
    </Button>
  );

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col items-start justify-between gap-3 @min-[22rem]:flex-row @min-[22rem]:gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={heading.id} className="font-medium">{heading.label}</h2>
          <p className="text-sm text-muted-foreground">
            {!web && (latest
              ? `Last backup: ${formatTime(latest.created_at)}.`
              : isSuccess && "No backups yet.")}{" "}
            {heading.description}
          </p>
        </div>
        {!web && backupButton}
      </div>
      {web && <div className="flex flex-wrap gap-2">
        {backupButton}
        <Button id={settingsCopy.restoreBackupFile.id} variant="outline" size="sm" disabled={backupNow.isPending}
          onClick={() => fileInput.current?.click()}>
          {settingsCopy.restoreBackupFile.label}
        </Button>
        <input ref={fileInput} type="file" accept=".zip" hidden onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) setRestoring({ file });
          event.currentTarget.value = "";
        }} />
      </div>}

      {backupNow.isError && (
        <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
          {String(backupNow.error)}
        </p>
      )}
      {error && (
        <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">
          {String(error)}
        </p>
      )}

      {backups && backups.length > 0 && (
        <ul className="rounded-lg bg-muted/50">
          {backups.map((backup) => (
            <li
              key={backup.id}
              className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3 text-sm"
            >
              <span className="min-w-0 tabular-nums">{formatTime(backup.created_at)}</span>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Restore backup from ${formatTime(backup.created_at)}`}
                onClick={() => setRestoring({ backup })}
              >
                Restore…
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={exportWarning.open} onOpenChange={open => !open && closeExportWarning()}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Export partial backup?</DialogTitle>
            <DialogDescription>
              {exportWarning.missingFiles === 1
                ? "1 file has yet to download. Exporting now will leave it out of the backup."
                : `${exportWarning.missingFiles} files have yet to download. Exporting now will leave them out of the backup.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline">Cancel</Button>} />
            <Button onClick={() => {
              closeExportWarning();
              backupNow.mutate(true);
            }}>
              Export anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <RestoreBackup
        source={restoring}
        onOpenChange={(open) => !open && setRestoring(null)}
      />
    </section>
  );
};

export default BackupsSection;
