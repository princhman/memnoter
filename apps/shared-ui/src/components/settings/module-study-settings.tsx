import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useModules } from "@/lib/modules";
import { StudyOptionFields } from "./study-option-fields";

const studySettingsEvent = "memnoter:module-study-settings";
export const studySettingsLabel = "Study settings";

export function requestStudySettings(moduleId: string) {
  window.dispatchEvent(new CustomEvent(studySettingsEvent, { detail: moduleId }));
}

export function ModuleStudySettings() {
  const [moduleId, setModuleId] = useState<string>();
  const { data: modules } = useModules();
  useEffect(() => {
    const open = (event: Event) => setModuleId((event as CustomEvent<string>).detail);
    window.addEventListener(studySettingsEvent, open);
    return () => window.removeEventListener(studySettingsEvent, open);
  }, []);
  if (!moduleId) return null;
  return <Dialog open onOpenChange={open => { if (!open) setModuleId(undefined); }}>
    <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{studySettingsLabel}</DialogTitle>
        <DialogDescription>{modules?.find(module => module.id === moduleId)?.name || "Untitled module"}<br />Inherited values follow Review settings.</DialogDescription>
      </DialogHeader>
      <StudyOptionFields key={moduleId} moduleId={moduleId} />
    </DialogContent>
  </Dialog>;
}
