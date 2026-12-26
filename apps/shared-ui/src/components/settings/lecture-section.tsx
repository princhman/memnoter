import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { IS_LINUX } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { lectureCommand, useLectureStatus, type LectureModel } from "@/lib/lecture";
import { SettingSwitch } from "./setting-switch";
import { settingsCopy } from "./settings-copy";

const details: Record<string, string> = {
  "parakeet-ultra": "25 European languages. By Moondream, CC BY 4.0.",
  "parakeet-unified": "English only. By NVIDIA, NVIDIA Open Model License.",
  "whisper-turbo": "About 99 languages, slower. By OpenAI, MIT.",
};
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

function run(command: string, args?: object) {
  void lectureCommand(command, args).catch(error => toast.error("Lecture recording", { description: String(error.message ?? error) }));
}

function ModelRow({ model, selected }: { model: LectureModel; selected: boolean }) {
  const percent = Math.min(99, Math.floor(100 * model.received / model.size));
  return (
    <div className="flex items-start justify-between gap-3 text-sm">
      <label className="flex min-w-0 cursor-pointer items-start gap-2">
        {/* WebKitGTK fills an unselected radio white, so it looks chosen. */}
        <input type="radio" name="lecture-model" checked={selected}
          className={cn("mt-1 accent-primary", IS_LINUX && !selected && "size-[13px] shrink-0 appearance-none rounded-full inset-ring inset-ring-muted-foreground")}
          onChange={() => run("recording_configure", { enabled: true, model: model.id })} />
        <span className="flex flex-col">
          <span className="font-medium">{model.name}</span>
          <span className="text-muted-foreground">{details[model.id]} {megabytes(model.size)}.</span>
          {model.downloading && <span role="status" className="tabular-nums text-muted-foreground">Downloading, {percent}%</span>}
          {model.error && <span role="alert" className="text-destructive">{model.error}</span>}
        </span>
      </label>
      {model.downloading
        ? <Button size="sm" variant="secondary" onClick={() => run("recording_cancel_download")}>Cancel</Button>
        : model.downloaded
          ? <Button size="sm" variant="ghost" aria-label={`Delete ${model.name}`} onClick={() => run("recording_delete_model", { model: model.id })}>Delete</Button>
          : selected && <Button size="sm" variant="secondary" onClick={() => run("recording_download", { model: model.id })}>{model.error || model.received ? "Retry" : "Download"}</Button>}
    </div>
  );
}

export default function LectureSection() {
  const status = useLectureStatus();
  if (!status) return null;
  return (
    <div className="flex flex-col gap-3">
      <SettingSwitch setting={settingsCopy.lecture} checked={status.enabled}
        onCheckedChange={enabled => run("recording_configure", { enabled, model: status.model })} />
      {(status.enabled || status.models.some(model => model.downloaded)) && (
        <fieldset className="flex flex-col gap-3">
          <legend className="mb-2 text-sm font-medium">Speech model</legend>
          {status.models.map(model => <ModelRow key={model.id} model={model} selected={model.id === status.model} />)}
          {status.voices && <p className="text-sm text-muted-foreground">Telling speakers apart adds {megabytes(status.voices.size)}, downloaded with the speech model. By NVIDIA, OpenMDW 1.1.
            {status.voices.downloading && <span role="status" className="tabular-nums"> Downloading, {Math.min(99, Math.floor(100 * status.voices.received / status.voices.size))}%</span>}
            {status.voices.error && <span role="alert" className="text-destructive"> Its download failed and will be tried again at the next launch.</span>}
          </p>}
        </fieldset>
      )}
    </div>
  );
}
