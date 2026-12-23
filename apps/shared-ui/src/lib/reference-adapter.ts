import { useSyncExternalStore } from "react";

// Stand-in for feat/references-core. Its store, list command, Settings toggle
// and APA formatter replace the bodies below; callers keep these signatures.

export type CslName = { family?: string; given?: string; literal?: string };
export type CslDate = { "date-parts"?: (number | string)[][]; literal?: string };
export type CslItem = {
  id?: string; type?: string; title?: string; author?: CslName[]; editor?: CslName[]; issued?: CslDate;
  "container-title"?: string; publisher?: string; "publisher-place"?: string; volume?: string | number;
  issue?: string | number; page?: string; edition?: string | number; DOI?: string; URL?: string;
};
export type ModuleReference = { id: string; citationKey: string; csl: CslItem };

const ENABLED = "memnoter.references.enabled";
const DEV_LIST = "memnoter.references.dev";
const listeners = new Set<() => void>();
const storage = () => (typeof localStorage === "undefined" ? null : localStorage);

export function referencesEnabled() { return storage()?.getItem(ENABLED) === "on"; }
export function setReferencesEnabled(on: boolean) { storage()?.setItem(ENABLED, on ? "on" : "off"); for (const listener of listeners) listener(); }
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export function useReferencesEnabled() { return useSyncExternalStore(subscribe, referencesEnabled, () => false); }

export async function listReferences(moduleId: string | null): Promise<ModuleReference[]> {
  if (!moduleId) return [];
  try {
    const all = JSON.parse(storage()?.getItem(DEV_LIST) ?? "{}") as Record<string, ModuleReference[]>;
    return all[moduleId] ?? all["*"] ?? [];
  } catch { return []; }
}

export const issuedYear = (item: CslItem) => String(item.issued?.["date-parts"]?.[0]?.[0] ?? item.issued?.literal ?? "n.d.");
const authorsOf = (item: CslItem) => item.author?.length ? item.author : item.editor ?? [];
const familyOf = (name: CslName) => name.literal ?? name.family ?? name.given ?? "";
const initials = (given?: string) => (given ?? "").split(/\s+/).filter(Boolean)
  .map(word => word.split("-").filter(Boolean).map(part => `${part[0].toUpperCase()}.`).join("-")).join(" ");

function citationNames(item: CslItem) {
  const names = authorsOf(item).map(familyOf);
  if (!names.length) return item.title ?? "Anonymous";
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} & ${names[1]}`;
  return `${names[0]} et al.`;
}

/** APA 7 parenthetical citation for one or more works: "(Smith, 2020; Lee & Park, 2019)". */
export function formatCitation(items: CslItem[]) {
  return `(${items.map(item => `${citationNames(item)}, ${issuedYear(item)}`).join("; ")})`;
}

function referenceNames(item: CslItem) {
  const names = authorsOf(item).map(name => name.literal ?? [name.family, initials(name.given)].filter(Boolean).join(", "));
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= 20) return `${names.slice(0, -1).join(", ")}, & ${names[names.length - 1]}`;
  return `${names.slice(0, 19).join(", ")}, … ${names[names.length - 1]}`;
}

/** APA 7 reference-list entries, sorted by first author. Plain text; the title is not italicised. */
export function formatBibliography(items: CslItem[]) {
  const entry = (item: CslItem) => {
    const names = referenceNames(item);
    const head = names ? `${names}${names.endsWith(".") ? "" : "."} (${issuedYear(item)}).` : "";
    const title = item.title ? `${item.title}${/[.?!]$/.test(item.title) ? "" : "."}` : "";
    const container = item["container-title"]
      ? `${item["container-title"]}${item.volume ? `, ${item.volume}` : ""}${item.issue ? `(${item.issue})` : ""}${item.page ? `, ${item.page}` : ""}.`
      : item.publisher ? `${item.publisher}.` : "";
    const link = item.DOI ? `https://doi.org/${item.DOI.replace(/^https?:\/\/doi\.org\//, "")}` : item.URL ?? "";
    return [names ? head : `${title} (${issuedYear(item)}).`, names ? title : "", container, link].filter(Boolean).join(" ");
  };
  return items.map(entry).sort((a, b) => a.localeCompare(b));
}
