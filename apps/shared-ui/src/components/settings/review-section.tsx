import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/lib/backend";
import { applyAnkiStudyDefaults, getStudyOptions, setStudyOptions, type GlobalStudyOptions } from "@/lib/card-state";
import { appStore, setAutoplayAudio, setLearnAhead, setSkipCardsCreatedToday } from "@/lib/store";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy, studyCopy } from "./settings-copy";
import { StudyOptionFields } from "./study-option-fields";

function AnkiDefaults() {
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    try {
      const { global: previous } = await getStudyOptions();
      await applyAnkiStudyDefaults();
      const { global: applied } = await getStudyOptions();
      const changed = (Object.keys(applied) as (keyof GlobalStudyOptions)[]).filter(field => previous[field] !== applied[field]);
      if (!changed.length) return;
      toast("Anki study settings applied", { action: {
        label: "Undo",
        onClick: async () => {
          try {
            const { global: current } = await getStudyOptions();
            const restore = changed.filter(field => current[field] === applied[field]);
            if (restore.length) await setStudyOptions(null, Object.fromEntries(restore.map(field => [field, previous[field]])));
          } catch (error) {
            toast.error("Could not undo Anki study settings", { description: String(error) });
          }
        },
      } });
    } catch (error) {
      toast.error("Could not apply Anki study settings", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };

  return <Button id={studyCopy.anki.id} variant="secondary" size="sm" className="w-fit" disabled={busy}
    onClick={() => void apply()}>{studyCopy.anki.label}</Button>;
}

export default function ReviewSection({ settingIds }: { settingIds?: ReadonlySet<string> }) {
  const learnAhead = useSelector(appStore, state => state.learnAhead);
  const autoplay = useSelector(appStore, state => state.autoplayAudio);
  const skipToday = useSelector(appStore, state => state.skipCardsCreatedToday);
  const audio = (!settingIds || settingIds.has(settingsCopy.autoplayAudio.id))
    && <SettingSwitch setting={settingsCopy.autoplayAudio} checked={autoplay} onCheckedChange={setAutoplayAudio} />;
  const local = <>
    {(!settingIds || settingIds.has(settingsCopy.learnAhead.id)) && <SettingSwitch setting={settingsCopy.learnAhead} checked={learnAhead} onCheckedChange={setLearnAhead} />}
    {(!settingIds || settingIds.has(settingsCopy.skipToday.id)) && <SettingSwitch setting={settingsCopy.skipToday} checked={skipToday} onCheckedChange={setSkipCardsCreatedToday} />}
  </>;
  return <section className="flex flex-col gap-3">
    {isTauri() ? <>
      {!settingIds && <p className="text-sm text-muted-foreground">Study settings sync across devices. Audio, Learn ahead and Skip cards added today are set on this device.</p>}
      <StudyOptionFields settingIds={settingIds} localSettings={audio} advancedSettings={local}
        preset={(!settingIds || settingIds.has(studyCopy.anki.id)) && <AnkiDefaults />} />
    </> : <>{audio}{local}</>}
  </section>;
}
