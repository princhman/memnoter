// How new lecture recordings are named and which folder in Files they go to.
// Kept on this computer, like the rest of the recording settings.
import { createStore } from "@tanstack/react-store";
import type { DocumentRecord } from "./documents";

export type LectureNames = { name: string; folder: string };

export const DEFAULT_LECTURE_NAME = "Lecture {date}, {time}";
export const LECTURE_FIELDS = [
  ["module", "Module"], ["number", "Number"], ["date", "Date"], ["time", "Time"], ["weekday", "Weekday"], ["month", "Month"], ["year", "Year"],
] as const;

const KEY = "lecture-names";

function load(): LectureNames {
  let saved: Partial<LectureNames> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? "{}"); } catch { /* Use the defaults. */ }
  return {
    name: typeof saved.name === "string" && saved.name.trim() ? saved.name : DEFAULT_LECTURE_NAME,
    folder: typeof saved.folder === "string" ? saved.folder : "",
  };
}

export const lectureNames = createStore<LectureNames>(load());

export function setLectureNames(patch: Partial<LectureNames>) {
  lectureNames.setState(old => ({ ...old, ...patch }));
  try { localStorage.setItem(KEY, JSON.stringify(lectureNames.state)); } catch { /* Lasts until restart. */ }
}

// Another window changed them.
if (typeof window !== "undefined") window.addEventListener?.("storage", event => { if (event.key === KEY) lectureNames.setState(load); });

export type LectureContext = { module: string; number: number; now: Date };

function fill(template: string, { module, number, now }: LectureContext) {
  const part = (options: Intl.DateTimeFormatOptions) => now.toLocaleString("en-US", options);
  const two = (value: number) => String(value).padStart(2, "0");
  const values: Record<string, string> = {
    // A slash would start another folder.
    module: (module.trim() || "Untitled module").replace(/\//g, "-"),
    number: String(number),
    date: `${now.getDate()} ${part({ month: "short" })}`,
    time: `${two(now.getHours())}:${two(now.getMinutes())}`,
    weekday: part({ weekday: "long" }),
    month: part({ month: "long" }),
    year: String(now.getFullYear()),
  };
  // Anything else in braces is the user's own text.
  return template.replace(/\{(\w+)\}/g, (text, key: string) => values[key.toLowerCase()] ?? text);
}

export const lectureName = (template: string, context: LectureContext) =>
  fill(template, context).trim() || fill(DEFAULT_LECTURE_NAME, context);

/** Folder names from the outermost in, joined with "/". Empty for no folder. */
export const lectureFolder = (template: string, context: LectureContext) =>
  fill(template, context).split("/").map(name => name.trim()).filter(Boolean).join("/");

/** The next recording's place among its module's, past any name already used. */
export function nextLectureNumber(template: string, documents: Pick<DocumentRecord, "kind" | "moduleId" | "name">[], moduleId: string, context: Omit<LectureContext, "number">, unfiled = 0) {
  const recordings = documents.filter(doc => doc.kind === "recording" && doc.moduleId === moduleId);
  const taken = new Set(recordings.map(doc => doc.name));
  let number = recordings.length + unfiled + 1;
  if (/\{number\}/i.test(template)) while (taken.has(lectureName(template, { ...context, number }))) number++;
  return number;
}
