import type { JSONContent } from "@tiptap/core";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useState } from "react";
import { dateKey, type Activity } from "@/lib/home-activity";
import { loadStoredNote } from "@/lib/note-index";
import { TOC_ID_ATTRIBUTE } from "@/lib/outline";
import { orderedNoteJSON } from "@/lib/section-order";
import { openSidebarSection } from "@/lib/sidebar-sections";
import type { Module } from "@/lib/types";
import { Button } from "./ui/button";

function text(node: JSONContent): string {
  return node.text ?? node.content?.map(text).join(node.type === "paragraph" || node.type === "heading" ? "" : " ") ?? "";
}

async function readExcerpt(id: string, sectionId?: string | null) {
  const doc = await loadStoredNote(id);
  try {
    const blocks = orderedNoteJSON(doc).content ?? [];
    const start = sectionId ? blocks.findIndex(b => b.attrs?.[TOC_ID_ATTRIBUTE] === sectionId) : 0;
    if (start < 0) return null;
    let title = "";
    let excerpt = "";
    let heading = "";
    let number = 0;
    let chapterNumber = 0;
    for (const [i, block] of blocks.entries()) {
      const chapter = block.type === "heading" && block.attrs?.level === 1;
      if (chapter) chapterNumber++;
      if (i < start) continue;
      if (chapter) {
        if (excerpt || (sectionId && i > start)) break;
        number = chapterNumber;
        heading = block.attrs?.[TOC_ID_ATTRIBUTE] ?? "";
        title = text(block);
      } else {
        const line = text(block).trim();
        if (line) excerpt += (excerpt ? " " : "") + line;
        if (excerpt.length > 350) break;
      }
    }
    if (!title && !excerpt) return null;
    return { title, number, heading, excerpt: excerpt.slice(0, 350) };
  } finally { doc.destroy(); }
}

export function Rediscover({ notes, modules, today, selected }: {
  notes: Activity[]; modules: Module[]; today: Date; selected?: string;
}) {
  const router = useRouter();
  const [index, setIndex] = useState(0);
  const key = dateKey(today);
  const matches = notes.filter(n => n.day.slice(5) === key.slice(5) || n.day.slice(8) === key.slice(8));
  const choices = matches.length ? matches : notes;
  const eligible = modules.filter(m => !selected || m.id === selected);
  const start = Number(key.replace(/-/g, "")) % Math.max(1, eligible.length);
  const candidates = choices.length ? choices : eligible.map((_, i) => ({
    moduleId: eligible[(start + i) % eligible.length].id, sectionId: null, day: "",
  }));
  const candidate = candidates[index % candidates.length];
  const module = eligible.find(m => m.id === candidate?.moduleId);
  const { data, isLoading } = useQuery({
    queryKey: ["home-excerpt", candidate?.moduleId, candidate?.sectionId],
    queryFn: () => readExcerpt(candidate.moduleId, candidate.sectionId),
    enabled: !!module, gcTime: 0, retry: false,
  });
  if (!module || (!data && !isLoading && candidates.length === 1)) return null;
  const heading = data?.heading;
  return <section className="space-y-3">
    <div className="flex items-center justify-between">
      <h2 className="font-heading font-semibold">{matches.length ? "On this day" : "Rediscover"}</h2>
      {candidates.length > 1 && <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <Button variant="ghost" size="icon-xs" aria-label="Previous note" onClick={() => setIndex((index + candidates.length - 1) % candidates.length)}><ChevronLeft /></Button>
        {index % candidates.length + 1} / {candidates.length}
        <Button variant="ghost" size="icon-xs" aria-label="Next note" onClick={() => setIndex((index + 1) % candidates.length)}><ChevronRight /></Button>
      </div>}
    </div>
    <button className="group block w-full cursor-pointer rounded-xl bg-control-accent/5 p-5 text-left hover:bg-control-accent/10"
      onClick={() => openSidebarSection(module.id, heading ? { kind: "heading", id: heading } : { kind: "document" }, router)}>
      <span className="flex items-center gap-2 text-xs font-medium text-link">
        <span className="truncate">{candidate.day && new Date(candidate.day + "T00:00:00").toLocaleDateString(undefined, { dateStyle: "medium" }) + " / "}{module.name}</span>
        <ArrowUpRight className="ml-auto size-4 shrink-0" />
      </span>
      {data?.title && <span className="mt-2 block truncate font-heading text-lg font-semibold">{module.heading_numbering && data.number + " "}{data.title}</span>}
      {data?.excerpt && <span className="mt-1 line-clamp-3 text-sm leading-relaxed">{data.excerpt}</span>}
    </button>
  </section>;
}
