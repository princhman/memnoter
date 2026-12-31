import { Popover } from "@base-ui/react/popover";
import { Check } from "lucide-react";
import { Button } from "./ui/button";

export const COLORS = [
  { label: "Black", value: "#000000" },
  { label: "Blue", value: "#2455DA" },
  { label: "Red", value: "#D32F40" },
  { label: "Green", value: "#14804A" },
  { label: "Purple", value: "#713AC7" },
  { label: "Orange", value: "#DA7817" },
  { label: "Pink", value: "#E6499A" },
];
export const toolButtonClass = "transition-none text-foreground active:bg-(--ghost-hover) active:opacity-75 aria-pressed:bg-control-accent/20 aria-expanded:aria-pressed:bg-control-accent/20";

export function InkDot({ color, diameter, checked }: { color: string; diameter: number; checked?: boolean }) {
  // Paper is white in both themes. Keep black ink black and separate the
  // swatch from the dark toolbar without changing the colour it represents.
  return <span aria-hidden="true" className="inline-flex items-center justify-center rounded-full text-white dark:shadow-[inset_0_0_0_1px_rgb(255_255_255/35%)]"
    style={{ width: diameter, height: diameter, backgroundColor: color }}>
    {checked && <Check className="size-3.5" />}
  </span>;
}

export function InkChoices({ color, width, min, max, onColor, onWidth }: {
  color: string; width: number; min: number; max: number;
  onColor(value: string): void; onWidth(value: number): void;
}) {
  return <>
    <Popover.Title className="text-sm font-medium">Ink colour</Popover.Title>
    <div className="flex flex-wrap gap-0.5">
      {COLORS.map(option => <Button key={option.value} variant="ghost" size="icon-lg" className={toolButtonClass}
        aria-label={option.label} title={option.label} aria-pressed={color.toUpperCase() === option.value} onClick={() => onColor(option.value)}>
        <InkDot color={option.value} diameter={26} checked={color.toUpperCase() === option.value} />
      </Button>)}
    </div>
    <label className="flex items-center justify-between gap-2 text-sm font-medium">
      Custom colour
      <input type="color" value={color.toLowerCase()} onChange={e => onColor(e.currentTarget.value)} />
    </label>
    <label className="flex flex-col gap-1 text-sm font-medium">
      Stroke width
      <input type="range" min={min} max={max} step={0.5} value={width} onChange={e => onWidth(e.currentTarget.valueAsNumber)} className="w-full accent-control-accent" />
    </label>
  </>;
}
