import { useSelector } from "@tanstack/react-store";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy } from "./settings-copy";
import { appStore, setAutoplayAudio, setLearnAhead, setSkipCardsCreatedToday } from "@/lib/store";

export default function ReviewSection({ settingIds }: { settingIds?: ReadonlySet<string> }) {
  const learnAhead = useSelector(appStore, (state) => state.learnAhead);
  const autoplay = useSelector(appStore, state => state.autoplayAudio);
  const skipToday = useSelector(appStore, (state) => state.skipCardsCreatedToday);
  return (
    <section className="flex flex-col gap-3">
      {(!settingIds || settingIds.has(settingsCopy.autoplayAudio.id)) && <SettingSwitch setting={settingsCopy.autoplayAudio} checked={autoplay} onCheckedChange={setAutoplayAudio} />}
      {(!settingIds || settingIds.has(settingsCopy.learnAhead.id)) && <SettingSwitch setting={settingsCopy.learnAhead} checked={learnAhead} onCheckedChange={setLearnAhead} />}
      {(!settingIds || settingIds.has(settingsCopy.skipToday.id)) && <SettingSwitch setting={settingsCopy.skipToday} checked={skipToday} onCheckedChange={setSkipCardsCreatedToday} />}
    </section>
  );
}
