import { audioExtension } from "./card-audio";
import type { JSONContent } from "@tiptap/core";
import { useEffect } from "react";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { legacySectionId, orderedNoteJSON, sectionBlockAt } from "./section-order";
import * as Y from "yjs";
import { call, capabilities, isSecondaryWindow } from "./backend";
import { applySavedContent, readNoteContent } from "./content";
import { listDocuments } from "./documents";
import { isNoteFromNewerVersion } from "./editor-schema";
import { backupDocument, documentBoundary, jsonToMarkdown, markdownLabel } from "./markdown-export";
import { TOC_ID_ATTRIBUTE } from "./outline";
import { queryClient } from "./query-client";
import { flushSaves } from "./saves";
import type { Module } from "./types";

export type LocalBackupSettings = { folder: string | null; enabled: boolean; splitByHeading?: boolean };

export const localBackupSettings = queryOptions({
  queryKey: ["local-backup-settings"],
  queryFn: () => call<LocalBackupSettings>("local_backup_settings"),
  enabled: capabilities.localBackup,
});

export const localBackupError = queryOptions({
  queryKey: ["local-backup-error"],
  queryFn: (): string | null => null,
  initialData: null,
  enabled: false,
});

export function noteFilename(module: Module) {
  const title = [...module.name.normalize("NFC").toLowerCase().replace(/[\u0000-\u001f/\\:*?"<>|#[\]]/g, " ")
    .trim().replace(/^\.+/, "")].slice(0, 45).join("").trim();
  const portableTitle = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *\./.test(title)
    ? `note-${title}` : title;
  return `${portableTitle || "Untitled"} - ${module.id}.md`;
}

export function backupImageExtension(mime: string) {
  return audioExtension(mime) ?? /^image\/([a-z0-9]+)(?:\+xml)?$/.exec(mime)?.[1] ?? "bin";
}

export function backupPdfAppendix(pdfs: Awaited<ReturnType<typeof listDocuments>>, moduleId: string, prefix = "") {
  const links = pdfs.filter(pdf => pdf.moduleId === moduleId)
    .map(pdf => `- [${markdownLabel(pdf.name)}](${prefix}attachments/${backupDocument(pdf).filename})`);
  return links.length ? [documentBoundary, "## Documents", ...links].join("\n") : "";
}

export type BackupSectionLayout = "h1" | "all-headings";

export function backupSections(doc: JSONContent, layout: BackupSectionLayout = "h1") {
  const sections: { offset: number; content: JSONContent[]; headingId: string | null }[] = [
    { offset: 0, content: [], headingId: null },
  ];
  for (const [offset, block] of (doc.content ?? []).entries()) {
    if (block.type === "heading" && (layout === "all-headings" || Number(block.attrs?.level ?? 1) === 1)) {
      const id = block.attrs?.[TOC_ID_ATTRIBUTE];
      sections.push({ offset, content: [], headingId: typeof id === "string" && id ? id : null });
    }
    sections[sections.length - 1].content.push(block);
  }
  return sections;
}

function backupHeadingAnchor(doc: Y.Doc, offset: number) {
  const heading = sectionBlockAt(doc.getXmlFragment("default"), offset);
  if (heading instanceof Y.XmlElement && heading._item && Number(heading.getAttribute("level")) === 1) {
    return legacySectionId(heading._item.id);
  }
}

export function backupOutlineRevision(doc: Y.Doc, sections = backupSections(orderedNoteJSON(doc))) {
  return JSON.stringify(sections.slice(1).map(({ headingId, offset }) => [headingId, backupHeadingAnchor(doc, offset)]));
}

export function backupSectionMarkdown(content: JSONContent[], imagePath: (id: string) => string) {
  return jsonToMarkdown({ type: "doc", content }, imagePath) + "\n";
}

export function backupSectionFilename(section: number, sectionCount: number, heading?: JSONContent) {
  const title = heading?.content?.map(node => node.text ?? "").join("") ?? "";
  const headingName = [...title.normalize("NFC").replace(/[^\p{L}\p{N} -]/gu, " ").replace(/ +/g, " ").trim()]
    .slice(0, 45).join("").trimEnd();
  const number = String(section).padStart(Math.max(4, String(sectionCount).length), "0");
  return `${number} - ${section === 0 ? "Preamble" : headingName || "Heading"}.md`;
}

export function backupNoteRevision(doc: Y.Doc) {
  if (doc.store.pendingStructs || doc.store.pendingDs) return;
  // A state vector alone misses delete-only updates.
  return Array.from(Y.encodeSnapshot(Y.snapshot(doc)), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function buildSnapshot(splitByHeading: boolean, shouldContinue: () => boolean) {
  const modules = await call<Module[]>("modules");
  const pdfs = await listDocuments();
  const files = await call<Record<string, string>>("local_backup_image_types");

  const snapshot: Record<string,
    | { kind: "ready"; name: string; filename: string; markdown: string; note_revision?: string; sections?: { filename: string; markdown: string; section?: number; heading_id?: string; outline_revision?: string }[]; attachments: Record<string, string> }
    | { kind: "skipped"; reason: string }> = {};

  for (const module of modules) {
    if (!shouldContinue()) return;
    const doc = new Y.Doc();
    try {
      const content = await readNoteContent(module.id);
      applySavedContent(doc, content);
      if (doc.store.pendingStructs || doc.store.pendingDs || isNoteFromNewerVersion(doc)) {
        throw new Error(`Cannot back up “${module.name}” until its content is supported and fully synced.`);
      }
      const attachments: Record<string, string> = {};
      function attachmentLink(id: string, extension: string) {
        const name = `${id}.${extension}`;
        attachments[name] = id;
        return `${splitByHeading ? "../" : ""}attachments/${name}`;
      }
      let missingImage = false;
      const contentJson = orderedNoteJSON(doc);
      const imagePath = (id: string) => {
        const mime = Object.prototype.hasOwnProperty.call(files, id) ? files[id] : undefined;
        if (!mime) {
          missingImage = true;
          return "";
        }
        const extension = backupImageExtension(mime);
        return attachmentLink(id, extension);
      };
      const noteSections = splitByHeading ? backupSections(contentJson) : undefined;
      const headingCounts = new Map<string, number>();
      for (const { headingId } of noteSections ?? []) {
        if (headingId) headingCounts.set(headingId, (headingCounts.get(headingId) ?? 0) + 1);
      }
      const outlineRevision = noteSections && backupOutlineRevision(doc, noteSections);
      const sections = noteSections?.flatMap(({ content, headingId }, section, all) => {
        const markdown = backupSectionMarkdown(content, imagePath);
        if (section === 0 && markdown === "\n" && all.length > 1) return [];
        const headingIdIsUnique = !!headingId && headingCounts.get(headingId) === 1;
        return [{
          filename: backupSectionFilename(section, all.length, content[0]), markdown, section,
          heading_id: headingIdIsUnique ? headingId : undefined,
          outline_revision: outlineRevision,
        }];
      });
      const markdown = sections ? "" : jsonToMarkdown(contentJson, imagePath);
      if (missingImage) {
        snapshot[module.id] = { kind: "skipped", reason: `An image in “${module.name}” is unavailable.` };
        continue;
      }
      for (const pdf of pdfs) {
        if (pdf.moduleId === module.id) attachments[backupDocument(pdf).filename] = pdf.contentId;
      }
      const pdfAppendix = backupPdfAppendix(pdfs, module.id, sections ? "../" : "");
      snapshot[module.id] = {
        kind: "ready",
        name: module.name,
        filename: noteFilename(module),
        markdown: [markdown, pdfAppendix].filter(Boolean).join("\n\n") + "\n",
        note_revision: backupNoteRevision(doc),
        sections: sections && [
          ...sections,
          ...(pdfAppendix ? [{ filename: "PDFs.md", markdown: pdfAppendix + "\n" }] : []),
        ],
        attachments,
      };
    } catch (error) {
      snapshot[module.id] = { kind: "skipped", reason: error instanceof Error ? error.message : String(error) };
    } finally {
      doc.destroy();
    }
  }
  const unassigned_documents = Object.fromEntries(pdfs.filter(doc => doc.moduleId === null)
    .map(doc => [doc.id, backupDocument(doc)]));
  return { modules: snapshot, unassigned_documents };
}

let backupTask: Promise<unknown> = Promise.resolve();

export function runBackupTask<T>(task: () => Promise<T>) {
  const result = backupTask.then(task, task);
  backupTask = result;
  return result;
}

type ReviewedBackupFile = { path: string; hash: string };
type BackupWarning = { message: string; reviewable: boolean };
type BackupResolution = { path: string; error: string | null };

export function resolveBackupFiles(folder: string, files: readonly ReviewedBackupFile[], automatic = false) {
  return runBackupTask(async () => {
    if (!await flushSaves()) throw new Error("Could not save your notes. Try updating the backup again.");
    const settings = queryClient.getQueryData(localBackupSettings.queryKey);
    if (settings?.folder !== folder || automatic && !settings.enabled) {
      throw new Error("The backup folder changed. Check for edits again.");
    }
    const splitByHeading = settings.splitByHeading ?? false;
    const snapshot = await buildSnapshot(splitByHeading, () => true);
    const results = await call<BackupResolution[]>("resolve_local_backup_edits", {
      folder, snapshot, splitByHeading, reviewed: files.map(({ path, hash }) => ({ path, hash })),
    });
    if (automatic && results.every(result => result.error === null)) {
      // Advance the revision of the other heading files after an automatic edit.
      await call("write_local_backup", { folder, snapshot, splitByHeading });
    }
    return results;
  });
}

export function useLocalBackup(checkForEdits: (folder: string, isActive: () => boolean) => Promise<void>) {
  const { data } = useQuery(localBackupSettings);
  const folder = data?.enabled ? data.folder : null;
  const splitByHeading = data?.splitByHeading ?? false;
  useEffect(() => {
    queryClient.setQueryData(localBackupError.queryKey, null);
    if (!folder || isSecondaryWindow()) return;

    let active = true;
    let running = false;
    const backup = async () => {
      if (running) return;
      running = true;
      try {
        await runBackupTask(async () => {
          if (!active) return;
          try {
            const snapshot = await buildSnapshot(splitByHeading, () => active);
            if (active && snapshot) {
              const warnings = await call<BackupWarning[]>("write_local_backup", { folder, snapshot, splitByHeading });
              const errors = warnings.filter(warning => !warning.reviewable).map(warning => warning.message);
              for (const error of errors) console.warn(error);
              if (active) queryClient.setQueryData(localBackupError.queryKey, errors.join("\n") || null);
            }
          } catch (error) {
            if (active) queryClient.setQueryData(localBackupError.queryKey,
              error instanceof Error ? error.message : String(error));
          }
          try {
            if (active) await checkForEdits(folder, () => active);
          } catch (error) {
            if (active) console.warn("Could not check the local backup for edits.", error);
          }
        });
      } finally {
        running = false;
      }
    };
    void backup();
    const timer = window.setInterval(() => void backup(), 10 * 60 * 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [folder, splitByHeading, checkForEdits]);
}
