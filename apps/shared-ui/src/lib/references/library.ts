/** A module's stored references and the core commands that change them. */
import { useQuery } from "@tanstack/react-query";
import { call, isTauri } from "@/lib/backend";
import { documentsKey } from "@/lib/use-documents";
import { writeOperation } from "@/lib/write-lifecycle";
import { toBibtex } from "./bibtex.ts";
import type { CslItem } from "./csl.ts";

export type Reference = {
  id: string;
  module_id: string;
  group_id: string | null;
  citation_key: string;
  csl: CslItem;
  saved_page_file_id: string | null;
  created_at: number;
  updated_at: number;
  /** Duplicates made on another device while apart, shown as this one. */
  aliases?: string[];
};
export type ReferenceGroup = { id: string; module_id: string; name: string; created_at: number; updated_at: number };
/** Text selected on a web page; `url` opens the page at it. */
export type Quote = { id: string; module_id: string; reference_id: string; text: string; url: string; created_at: number; updated_at: number };
/** `highlights` are marks on pages that need no reference. */
export type ReferenceLibrary = { groups: ReferenceGroup[]; references: Reference[]; quotes: Quote[]; highlights: Quote[] };
export type NewReference = { csl: CslItem; citationKey?: string; savedPageFileId?: string };

// Under the documents key, so sync and other windows refresh it with Files.
export const referencesKey = (moduleId: string) => [...documentsKey, "references", moduleId];

export const useReferences = (moduleId: string, enabled: boolean) => useQuery({
  queryKey: referencesKey(moduleId),
  queryFn: () => call<ReferenceLibrary>("references", { moduleId }),
  enabled,
});

const write = <T>(command: string, args: object) => writeOperation(() => call<T>(command, args));

export const createReferences = (moduleId: string, groupId: string | null, entries: NewReference[]) =>
  write<Reference[]>("create_references", { moduleId, groupId, entries });
export const updateReference = (id: string, csl: CslItem, citationKey?: string) =>
  write<Reference>("update_reference", { id, csl, citationKey });
export const moveReference = (id: string, groupId: string | null) => write<null>("move_reference", { id, groupId });
export const deleteReference = (id: string) => write<null>("delete_reference", { id });
export const createReferenceGroup = (moduleId: string, name: string) =>
  write<ReferenceGroup>("create_reference_group", { moduleId, name });
export const renameReferenceGroup = (id: string, name: string) => write<null>("rename_reference_group", { id, name });
export const deleteReferenceGroup = (id: string) => write<null>("delete_reference_group", { id });

export const deleteQuote = (id: string) => write<null>("delete_reference_quote", { id });
/** "Reference" on a saved page: the whole page, or `text` as a quote of it. */
export const referenceFromSavedPage = (documentId: string, text: string) =>
  write<{ reference_id: string; title: string; quote_id: string | null }>("reference_from_saved_page", { documentId, text });
export const highlightSavedPage = (documentId: string, text: string) =>
  write<null>("highlight_saved_page", { documentId, text });

/** Saves the references as a .bib file the reader chooses a place for. */
export async function exportBibtex(name: string, references: Reference[]) {
  const contents = toBibtex(references.map(reference => ({ citationKey: reference.citation_key, csl: reference.csl })));
  const fileName = `${name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "References"}.bib`;
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("save_bibtex", { fileName, contents });
    return;
  }
  const url = URL.createObjectURL(new Blob([contents], { type: "application/x-bibtex" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url));
}
