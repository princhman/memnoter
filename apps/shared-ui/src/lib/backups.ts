import { MUTATIONS } from "@/lib/write-lifecycle";
import { flushAll, isWriteAdmitted, isRestoring } from "./write-lifecycle";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { call as invoke, isWebHost } from "./backend.ts";
import { exportWebBackup } from "./web-core/client";
import { downloadWebFile } from "./web-shell";

export type Backup = { id: string; created_at: number };

// The Settings button and palette share admission, flush, and cache refresh.
export function useBackupNow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [MUTATIONS.backupNow],
    mutationFn: async (allowMissing: boolean) => {
      const blocked = () => !isWriteAdmitted() || isRestoring();
      if (blocked() || queryClient.isMutating({ mutationKey: [MUTATIONS.backupNow] }) > 1) {
        throw new Error("A backup or restore is already in progress.");
      }
      await flushAll();
      if (blocked()) throw new Error("Restore is in progress.");
      if (isWebHost()) {
        const bytes = await exportWebBackup(allowMissing);
        if ("missingFiles" in bytes) return bytes;
        const day = new Date().toISOString().slice(0, 10);
        downloadWebFile(`Memnoter Backup ${day}.zip`, new Blob([bytes], { type: "application/zip" }));
        return;
      }
      return invoke<Backup>("backup_now");
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["backups"] }),
  });
}
