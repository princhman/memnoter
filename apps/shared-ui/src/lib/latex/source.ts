import type { LatexProject } from "./project";
export interface OutlineEntry { title: string; level: number; line: number; from: number }
export function outline(source: string): OutlineEntry[] {
  const result: OutlineEntry[] = []; let from = 0;
  for (const [index, raw] of source.split("\n").entries()) {
    const text = raw.replace(/(?<!\\)%.*$/, "");
    const match = /\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]+)\}/.exec(text);
    if (match) result.push({ title: match[2], level: ["part", "chapter", "section", "subsection", "subsubsection"].indexOf(match[1]), line: index + 1, from });
    from += raw.length + 1;
  }
  return result;
}
export function projectKeys(project: LatexProject, kind: "label" | "cite") {
  const keys = new Set<string>();
  for (const path of project.files.keys()) {
    const value = project.read(path);
    if (typeof value !== "string") continue;
    const pattern = kind === "label" ? /\\label\{([^}]+)\}/g : /@\w+\s*\{\s*([^,\s]+)|\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g;
    for (const match of value.matchAll(pattern)) keys.add(match[1] ?? match[2]);
  }
  return [...keys];
}
