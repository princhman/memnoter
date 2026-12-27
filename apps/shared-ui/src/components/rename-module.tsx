import { useMutation } from "@tanstack/react-query";
import { call as invoke } from "../lib/backend.ts";
import { useState } from "react";
import { NameDialog } from "./name-dialog";
import { modulesCache } from "@/lib/modules";

const RenameModule = ({
  moduleName,
  moduleId,
  open,
  onOpenChange,
}: {
  moduleName: string;
  moduleId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? moduleName;

  const mutation = useMutation({
    mutationFn: async (name: string) => {
      await invoke("rename_module", { moduleId, name });
    },
    onSuccess: (_, savedName) => {
      modulesCache.rename(moduleId, savedName);
      setDraft(null);
      onOpenChange(false);
    },
  });

  return (
    <NameDialog subject="module" open={open} renaming name={name} placeholder="Mathematics"
      pending={mutation.isPending} error={mutation.error?.message}
      onNameChange={value => {
        if (mutation.isError) mutation.reset();
        setDraft(value);
      }}
      onSave={() => mutation.mutate(name.trim())}
      onClose={() => {
        setDraft(null);
        mutation.reset();
        onOpenChange(false);
      }} />
  );
};

export default RenameModule;
