import { useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { AudioLines, ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { isOnboardingSandbox } from "@/lib/backend";
import { IS_LINUX } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { isComposingKey } from "@/lib/shortcuts";
import { lectureCommand, useLectureStatus, type LectureModel } from "@/lib/lecture";
import { Input } from "@/components/ui/input";
import { DEFAULT_LECTURE_NAME, LECTURE_FIELDS, lectureFolder, lectureName, lectureNames, setLectureNames } from "@/lib/lecture-names";
import { LabFeature } from "./lab-feature";
import { settingsCopy, type SettingCopy } from "./settings-copy";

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

/** A name with fields filled in when a recording starts. */
function TemplateField({ setting, value, placeholder, example, onSave }: {
  setting: SettingCopy; value: string; placeholder: string; example: (template: string) => string; onSave: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const caret = useRef<number>(undefined);
  const [draft, setDraft] = useState<string>();
  const text = draft ?? value;
  const save = () => {
    if (draft !== undefined && draft !== value) onSave(draft);
    setDraft(undefined);
  };
  // An input keeps its selection while the menu has the focus.
  const insert = (field: string) => {
    const start = input.current?.selectionStart ?? text.length;
    const token = `{${field}}`;
    caret.current = start + token.length;
    setDraft(text.slice(0, start) + token + text.slice(input.current?.selectionEnd ?? start));
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <label htmlFor={setting.id} className="font-medium">{setting.label}</label>
        {setting.description && <p className="text-muted-foreground">{setting.description}</p>}
      </div>
      <div className="flex items-center gap-2">
        <Input ref={input} id={setting.id} value={text} placeholder={placeholder} maxLength={120} autoComplete="off" spellCheck={false}
          aria-describedby={`${setting.id}-example`}
          onFocus={() => {
            if (caret.current === undefined) return;
            input.current?.setSelectionRange(caret.current, caret.current);
            caret.current = undefined;
          }}
          onChange={event => setDraft(event.target.value)} onBlur={save}
          onKeyDown={event => {
            if (isComposingKey(event.nativeEvent)) return;
            if (event.key === "Enter") save();
            if (event.key === "Escape" && draft !== undefined) { event.stopPropagation(); setDraft(undefined); }
          }} />
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button type="button" variant="secondary" size="sm" className="shrink-0" aria-label={`Insert into ${setting.label.toLowerCase()}`} />}>
            Insert<ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" finalFocus={input}>
            {LECTURE_FIELDS.map(([field, label]) => <DropdownMenuItem key={field} onClick={() => insert(field)}>{label}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <p id={`${setting.id}-example`} className="text-muted-foreground">{example(text)}</p>
    </div>
  );
}

function LectureNameSettings() {
  const { name, folder } = useSelector(lectureNames, state => state);
  const sample = { module: "Logic", number: 1, now: new Date() };
  return <>
    <TemplateField setting={settingsCopy.lectureName} value={name} placeholder={DEFAULT_LECTURE_NAME}
      example={template => `Example: ${lectureName(template, sample)}`}
      onSave={name => setLectureNames({ name: name.trim() || DEFAULT_LECTURE_NAME })} />
    <TemplateField setting={settingsCopy.lectureFolder} value={folder} placeholder="No folder"
      example={template => {
        const path = lectureFolder(template, sample);
        return path ? `Example: ${path.split("/").join(" / ")}` : "Use / for a folder inside a folder.";
      }}
      onSave={folder => setLectureNames({ folder })} />
  </>;
}

export default function LectureSection() {
  const status = useLectureStatus();
  if (!status) return null;
  return (
    <LabFeature icon={AudioLines} setting={settingsCopy.lecture} checked={status.enabled} disabled={isOnboardingSandbox()}
      onCheckedChange={enabled => run("recording_configure", { enabled, model: status.model })}>
      {status.enabled && <LectureNameSettings />}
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
    </LabFeature>
  );
}
