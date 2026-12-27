import { settingsCopy } from "./settings-copy";
import { useMutation, useQuery } from "@tanstack/react-query";
import { openBackupEdits } from "./backup-edits-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { call } from "@/lib/backend";
import { localBackupError, localBackupSettings, type LocalBackupSettings } from "@/lib/local-backup";
import { queryClient } from "@/lib/query-client";

export default function LocalBackupSection() {
  const { data, error: loadError, isPending } = useQuery(localBackupSettings);
  const { data: backupError } = useQuery(localBackupError);
  const save = useMutation({
    mutationFn: (action: { kind: "pick" } | { kind: "toggle"; enabled: boolean } | { kind: "layout"; splitByHeading: boolean }) =>
      action.kind === "pick"
        ? call<LocalBackupSettings>("pick_local_backup_folder")
        : action.kind === "toggle"
          ? call<LocalBackupSettings>("set_local_backup_enabled", { enabled: action.enabled })
          : call<LocalBackupSettings>("set_local_backup_layout", { splitByHeading: action.splitByHeading }),
    onSuccess: settings => queryClient.setQueryData(localBackupSettings.queryKey, settings),
  });
  const check = useMutation({
    mutationFn: openBackupEdits,
  });
  const error = loadError ?? save.error ?? check.error ?? backupError;

  return (
    <section aria-labelledby={settingsCopy.localBackup.id} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id={settingsCopy.localBackup.id} className="font-medium">{settingsCopy.localBackup.label}</h2>
        <p className="text-sm text-muted-foreground">
          {settingsCopy.localBackup.description}
        </p>
      </div>
      <div className="flex flex-col items-start justify-between gap-3 text-sm @min-[22rem]:flex-row @min-[22rem]:items-center @min-[22rem]:gap-4">
        <span className="min-w-0 wrap-anywhere">{data?.folder ?? "Backup folder"}</span>
        <Button variant="outline" size="sm" className="shrink-0" disabled={isPending || save.isPending || check.isPending}
          onClick={() => save.mutate({ kind: "pick" })}>
          {data?.folder ? "Change folder" : "Choose folder"}
        </Button>
      </div>
      <label className="flex items-center justify-between gap-4 text-sm">
        <span id={settingsCopy.automaticBackup.id}>{settingsCopy.automaticBackup.label}</span>
        <Switch checked={data?.enabled ?? false} disabled={!data?.folder || save.isPending || check.isPending}
          onCheckedChange={enabled => save.mutate({ kind: "toggle", enabled })} />
      </label>
      <label className="flex items-center justify-between gap-4 text-sm">
        <span id={settingsCopy.splitBackup.id}>{settingsCopy.splitBackup.label}</span>
        <Switch checked={data?.splitByHeading ?? false} disabled={isPending || !!loadError || save.isPending || check.isPending}
          onCheckedChange={splitByHeading => save.mutate({ kind: "layout", splitByHeading })} />
      </label>
      {error && <p role="alert" className="wrap-anywhere whitespace-pre-line text-sm text-destructive">{error instanceof Error ? error.message : String(error)}</p>}
      <div>
        <Button id={settingsCopy.checkBackup.id} variant="outline" size="sm" className="h-auto min-h-7 max-w-full whitespace-normal" disabled={!data?.folder || check.isPending || save.isPending}
          onClick={() => { if (data?.folder) check.mutate(data.folder); }}>
          {check.isPending ? "Checking backup…" : settingsCopy.checkBackup.label}
        </Button>
      </div>
    </section>
  );
}
