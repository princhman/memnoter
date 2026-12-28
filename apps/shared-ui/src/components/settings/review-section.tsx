import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import { applyAnkiStudyDefaults, undoAnkiStudyDefaults } from "@/lib/card-state";
import { appStore, setAutoplayAudio, setLearnAhead, setSkipCardsCreatedToday, setTypeAnswer } from "@/lib/store";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy, studyCopy } from "./settings-copy";
import { StudyOptionFields } from "./study-option-fields";

function AnkiDefaults() {
  const [busy, setBusy] = useState(false);
  const apply = async () => {
    setBusy(true);
    try {
      const previous = await applyAnkiStudyDefaults();
      if (!Object.keys(previous).length) return;
      toast("Anki study settings applied", { action: {
        label: "Undo",
        onClick: async event => {
          event.currentTarget.blur();
          try {
            await undoAnkiStudyDefaults(previous);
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
  const typeAnswer = useSelector(appStore, state => state.typeAnswer);
  const skipToday = useSelector(appStore, state => state.skipCardsCreatedToday);
  const audio = (!settingIds || settingIds.has(settingsCopy.autoplayAudio.id))
    && <SettingSwitch setting={settingsCopy.autoplayAudio} checked={autoplay} onCheckedChange={setAutoplayAudio} />;
  const typing = (!settingIds || settingIds.has(settingsCopy.typeAnswer.id))
    && <SettingSwitch setting={settingsCopy.typeAnswer} checked={typeAnswer} onCheckedChange={setTypeAnswer} />;
  const local = <>
    {(!settingIds || settingIds.has(settingsCopy.learnAhead.id)) && <SettingSwitch setting={settingsCopy.learnAhead} checked={learnAhead} onCheckedChange={setLearnAhead} />}
    {(!settingIds || settingIds.has(settingsCopy.skipToday.id)) && <SettingSwitch setting={settingsCopy.skipToday} checked={skipToday} onCheckedChange={setSkipCardsCreatedToday} />}
  </>;
  return <section className="flex flex-col gap-3">
    {isTauri() || hasWebShell() ? <>
      {!settingIds && <p className="text-sm text-muted-foreground">Study settings sync across devices. Audio, Type the answer, Learn ahead and Skip cards added today are set on this device.</p>}
      <StudyOptionFields settingIds={settingIds} localSettings={<>{audio}{typing}</>} advancedSettings={local}
        preset={(!settingIds || settingIds.has(studyCopy.anki.id)) && <AnkiDefaults />} />
    </> : <>{audio}{typing}{local}</>}
  </section>;
}
