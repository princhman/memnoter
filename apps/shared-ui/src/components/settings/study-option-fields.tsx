import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { IconTooltip } from "@/components/ui/icon-tooltip";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getStudyOptions, setStudyOptions, studyOptionsKey, type GlobalStudyOptions, type StudyOptions } from "@/lib/card-state";
import { SettingSwitch, settingRowClass } from "./setting-switch";
import { studyCopy } from "./settings-copy";

type Field = keyof GlobalStudyOptions;
const allHours = Array.from({ length: 24 }, (_, hour) => {
  const time = new Date(2000, 0, 1, hour);
  return [String(hour), time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })] as const;
});

export function StudyChoice({ label, value, choices, disabled, onChange }: {
  label: string;
  value: string;
  choices: readonly (readonly [string, string])[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<Button variant="secondary" size="sm" disabled={disabled} aria-label={`${label}: ${choices.find(([id]) => id === value)?.[1] ?? "Choose"}`} />}>
      <span className="min-w-0 truncate">{choices.find(([id]) => id === value)?.[1] ?? "Choose"}</span>
      <ChevronDown />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-64 overflow-y-auto">
      <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
        {choices.map(([id, text]) => <DropdownMenuRadioItem value={id} key={id} closeOnClick>{text}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </DropdownMenuContent>
  </DropdownMenu>;
}

const numericFields = {
  newPerDay: { min: 0, max: 4_294_967_295, empty: "No limit" },
  reviewsPerDay: { min: 0, max: 4_294_967_295, empty: "No limit" },
  desiredRetention: { min: 70, max: 97, suffix: "%", room: "pr-7" },
  maxInterval: { min: 1, max: 36_500, suffix: "days", room: "pr-11" },
  leechThreshold: { min: 1, max: 36_500, suffix: "lapses", room: "pr-14" },
} as const;

function StudyNumber({ field, value, disabled, describedBy, onChange }: {
  field: keyof typeof numericFields;
  value: number | null;
  disabled: boolean;
  describedBy?: string;
  onChange: (value: number | null) => void;
}) {
  const setting = studyCopy[field];
  const bounds = numericFields[field];
  const original = value === null ? "" : String(field === "desiredRetention" ? Math.round(value * 100) : value);
  const editing = useRef(false);
  const [draft, setDraft] = useState<string>();
  useEffect(() => {
    if (!disabled && !editing.current) setDraft(undefined);
  }, [disabled, original]);

  return <div className="relative">
    <Input aria-label={setting.label} aria-describedby={describedBy}
      className={`w-28 appearance-textfield px-2 text-right tabular-nums placeholder:text-xs [&::-webkit-inner-spin-button]:appearance-none ${"room" in bounds ? bounds.room : ""}`}
      type="number" min={bounds.min} max={bounds.max} step={1} value={draft ?? original} disabled={disabled}
      placeholder={"empty" in bounds ? bounds.empty : undefined}
      onFocus={() => { editing.current = true; }}
      onChange={event => setDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        event.currentTarget.blur();
      }}
      onBlur={event => {
        editing.current = false;
        const input = event.currentTarget;
        if (input.value === original && input.validity.valid) {
          setDraft(undefined);
          return;
        }
        if (!input.validity.valid || (input.value === "" && !("empty" in bounds))) {
          setDraft(undefined);
          toast.error(`Enter a whole number from ${bounds.min.toLocaleString()} to ${bounds.max.toLocaleString()}.`);
          return;
        }
        onChange(input.value === "" ? null : input.valueAsNumber / (field === "desiredRetention" ? 100 : 1));
      }}
    />
    {"suffix" in bounds && <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{bounds.suffix}</span>}
  </div>;
}

const everyday = ["newPerDay", "reviewsPerDay", "wholeDayAtOnce", "dayStartHour", "burySiblings", "desiredRetention"] as const;
const advanced = ["newCardOrder", "leechAction", "leechThreshold", "maxInterval"] as const;
const isModuleField = (field: Field): field is keyof StudyOptions => field !== "wholeDayAtOnce" && field !== "dayStartHour";

export function StudyOptionFields({ moduleId, settingIds, localSettings, advancedSettings, preset }: {
  moduleId?: string;
  settingIds?: ReadonlySet<string>;
  localSettings?: React.ReactNode;
  advancedSettings?: React.ReactNode;
  preset?: React.ReactNode;
}) {
  const { data, isError, refetch } = useQuery({ queryKey: studyOptionsKey, queryFn: getStudyOptions });
  const [busy, setBusy] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  if (!data) return <>
    {localSettings}
    {advancedSettings}
    {isError && <Button variant="secondary" onClick={() => void refetch()}>Retry loading study settings</Button>}
  </>;

  const overrides = moduleId ? data.overrides[moduleId] : undefined;
  const values = { ...data.global, ...overrides };
  const save = async (field: Field, value?: GlobalStudyOptions[Field]) => {
    if (busy) return;
    setBusy(true);
    try {
      const patch = value === undefined ? {} : { [field]: value };
      if (moduleId && isModuleField(field)) await setStudyOptions(moduleId, patch, value === undefined ? [field] : undefined);
      else await setStudyOptions(null, patch);
      await refetch();
    } catch (error) {
      toast.error("Could not change study settings", { description: String(error) });
    } finally {
      setBusy(false);
    }
  };
  const shown = (field: Field) => (!moduleId || isModuleField(field)) && (!settingIds || settingIds.has(studyCopy[field].id));
  const row = (field: Field) => {
    const copy = { ...studyCopy[field], id: moduleId ? `${studyCopy[field].id}-${moduleId}` : studyCopy[field].id };
    const overridden = overrides && field in overrides;
    const inherited = moduleId && !overridden;
    const description = [copy.description, inherited ? "Inherited." : undefined].filter(Boolean).join(" ");
    const reset = moduleId && <div className="w-6 shrink-0">
      {overridden && <IconTooltip label={`Reset ${copy.label} to inherited`}>
        <Button variant="ghost" size="icon-xs" aria-label={`Reset ${copy.label} to inherited`} disabled={busy} onClick={() => void save(field)}>
          <RotateCcw />
        </Button>
      </IconTooltip>}
    </div>;
    const toggle = field === "wholeDayAtOnce" || field === "burySiblings";
    if (toggle) return <div key={field} className="flex items-start gap-1">
      <div className="min-w-0 flex-1">
        <SettingSwitch setting={{ ...copy, description }} checked={values[field]} disabled={busy}
          onCheckedChange={value => void save(field, value)} />
      </div>
      {reset}
    </div>;

    const descriptionId = description ? `${copy.id}-description` : undefined;
    const choice = field === "dayStartHour"
      ? <StudyChoice label={copy.label} value={String(values[field])} choices={allHours} disabled={busy}
          onChange={value => void save(field, Number(value))} />
      : field === "newCardOrder"
        ? <StudyChoice label={copy.label} value={values[field]} choices={[["created", "Oldest first"], ["random", "Random"]]}
            disabled={busy} onChange={value => void save(field, value as StudyOptions["newCardOrder"])} />
        : field === "leechAction"
          ? <StudyChoice label={copy.label} value={values[field]} choices={[["off", "Do nothing"], ["tag", "Tag"], ["tagAndSuspend", "Tag and suspend"]]}
              disabled={busy} onChange={value => void save(field, value as StudyOptions["leechAction"])} />
          : <StudyNumber field={field} value={values[field]} disabled={busy} describedBy={descriptionId} onChange={value => void save(field, value)} />;
    return <div id={copy.id} key={field} className={settingRowClass}>
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="font-medium">{copy.label}</h2>
        {description && <p id={descriptionId} className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <div className="flex max-w-[55%] shrink-0 items-center gap-1">{choice}{reset}</div>
    </div>;
  };

  const extra = advanced.filter(shown);
  const hasAdvanced = extra.length > 0 || advancedSettings;
  return <>
    {everyday.filter(shown).map(row)}
    {localSettings}
    {hasAdvanced && (settingIds ? <>{extra.map(row)}{advancedSettings}</> : <div className="grid gap-3">
      <Button variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground"
        aria-expanded={advancedOpen} onClick={() => setAdvancedOpen(!advancedOpen)}>
        <ChevronRight className={advancedOpen ? "rotate-90" : ""} />Advanced
      </Button>
      {advancedOpen && <>{extra.map(row)}{advancedSettings}</>}
    </div>)}
    {preset}
  </>;
}
