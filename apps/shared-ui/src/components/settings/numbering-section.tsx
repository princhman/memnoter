import { modulesCache } from "@/lib/modules";
import { useMutation } from "@tanstack/react-query";
import { call } from "@/lib/backend";
import type { Module } from "@/lib/types";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy } from "./settings-copy";

export default function NumberingSection({ module }: { module: Module }) {
  const numbering = useMutation({
    mutationFn: (enabled: boolean) =>
      call("set_module_numbering", { moduleId: module.id, enabled }),
    onSuccess: () => modulesCache.invalidate(),
  });
  return (
    <section className="flex flex-col items-center gap-1">
      <SettingSwitch setting={settingsCopy.numbering} checked={module.heading_numbering} moduleName={module.name}
        disabled={numbering.isPending} onCheckedChange={enabled => numbering.mutate(enabled)} />
      {numbering.isError && (
        <p role="alert" className="text-sm text-destructive">{String(numbering.error)}</p>
      )}
    </section>
  );
}
