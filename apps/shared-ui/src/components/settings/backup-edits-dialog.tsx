import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { createStore, useSelector } from "@tanstack/react-store";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { toast } from "sonner";
import * as Y from "yjs";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useActiveEditor } from "@/lib/active-editor-context";
import { applyAutomaticBackupEdits, applyBackupHunks, buildBackupReview, readBackupEdits, recheckBackupFiles, type BackupReviewFile, type NoteFile } from "@/lib/backup-edit-review";
import { backupNoteRevision, localBackupSettings, resolveBackupFiles, runBackupTask } from "@/lib/local-backup";
import { queryClient } from "@/lib/query-client";
import { isSecondaryWindow } from "@/lib/backend";
import { lastNoteEditAt, saveQueue } from "@/lib/saves";
import { backupReviewCopy } from "./settings-copy";

const backupReview = createStore<{ folder: string; files: BackupReviewFile[] } | null>(null);
const toastId = "local-backup-edits";
const shownByFolder = new Map<string, Map<string, string>>();

function shownEdits(folder: string) {
  const cached = shownByFolder.get(folder);
  if (cached) return cached;
  const hashes = new Map<string, string>();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(`local-backup-edits:${folder}`) ?? "{}");
    if (saved && typeof saved === "object") {
      for (const [path, hash] of Object.entries(saved)) {
        if (typeof hash === "string") hashes.set(path, hash);
      }
    }
  } catch { /* Keep tracking edits in this session if storage is unavailable. */ }
  shownByFolder.set(folder, hashes);
  return hashes;
}

function rememberEdits(folder: string, hashes: Map<string, string>) {
  shownByFolder.set(folder, hashes);
  try {
    localStorage.setItem(`local-backup-edits:${folder}`, JSON.stringify(Object.fromEntries(hashes)));
  } catch { /* The in-memory hashes still suppress repeated notices. */ }
}

export async function openBackupEdits(folder: string) {
  const shown = shownEdits(folder);
  const edited = await readBackupEdits(folder);
  const files = await buildBackupReview(edited);
  if (queryClient.getQueryData(localBackupSettings.queryKey)?.folder !== folder || backupReview.state) return;
  if (shownEdits(folder) === shown) rememberEdits(folder, new Map(edited.map(file => [file.path, file.hash])));
  toast.dismiss(toastId);
  backupReview.setState(() => ({ folder, files }));
}

export async function notifyOfBackupEdits(folder: string, isActive: () => boolean) {
  const edited = (await readBackupEdits(folder)).filter(file => file.path.startsWith("attachments/"));
  if (!isActive()) return;
  const shown = shownEdits(folder);
  const fresh = edited.filter(file => shown.get(file.path) !== file.hash);
  if (fresh.length || shown.size !== edited.length) rememberEdits(folder, new Map(edited.map(file => [file.path, file.hash])));
  if (!edited.length) toast.dismiss(toastId);
  if (!fresh.length) return;

  toast(`Edits found in the backup: ${fresh.length} file${fresh.length === 1 ? "" : "s"}`, {
    id: toastId,
    closeButton: true,
    duration: 8000,
    action: {
      label: "Review",
      onClick: () => {
        if (isActive()) void openBackupEdits(folder).catch(error => {
          toast.error(error instanceof Error ? error.message : "Could not review the backup edits.");
        });
      },
    },
  });
}

function useAutomaticBackupEdits() {
  const { data } = useQuery(localBackupSettings);
  const folder = data?.enabled ? data.folder : null;
  const splitByHeading = data?.splitByHeading ?? false;
  const { activeEditor } = useActiveEditor();
  const reasonToReview = useEffectEvent(({ moduleId, revision }: NoteFile) => {
    if (saveQueue.pending(moduleId).length) return "recent-activity";
    if (activeEditor?.moduleId !== moduleId) return;
    const doc: unknown = ySyncPluginKey.getState(activeEditor.editor.state)?.doc;
    if (!(doc instanceof Y.Doc)) return "revision";
    if (Date.now() - (lastNoteEditAt(doc) ?? -Infinity) < 5_000) return "recent-activity";
    if (backupNoteRevision(doc) !== revision) return "revision";
  });

  useEffect(() => {
    if (!folder || isSecondaryWindow()) return;
    let active = true;
    let timer: number | undefined;
    let seen = new Map<string, string>();
    const offered = new Map<string, string>();
    const isActive = () => active && !backupReview.state;
    const poll = async () => {
      try {
        if (!isActive()) return;
        const edits = await readBackupEdits(folder, true);
        if (!isActive()) return;
        const current = new Map(edits.map(file => [file.path, file.hash]));
        for (const path of offered.keys()) if (current.get(path) !== offered.get(path)) offered.delete(path);
        const stable = (file: { path: string; hash: string }) => seen.get(file.path) === file.hash;
        // Require the same bytes in two polls so editor saves have time to settle.
        const ready = edits.filter(file => stable(file) && offered.get(file.path) !== file.hash &&
          !edits.some(other => other.moduleId && other.moduleId === file.moduleId && !stable(other)));
        seen = current;
        const review = await buildBackupReview(ready);
        if (!isActive() || !review.length) return;
        const eligible = new Map(review.filter(canApplyAutomatically).map(file => [file.path, file]));
        const groups = new Map<string, NoteFile[]>();
        const blockedModules = new Set<string>();
        for (const edit of edits) {
          if (edit.moduleId && !eligible.has(edit.path)) blockedModules.add(edit.moduleId);
        }
        for (const file of eligible.values()) {
          if (blockedModules.has(file.moduleId)) continue;
          const group = groups.get(file.moduleId) ?? [];
          group.push(file);
          groups.set(file.moduleId, group);
        }
        const recentlyEdited = new Set<string>();
        for (const files of groups.values()) {
          if (!isActive()) return;
          const canCommit = () => {
            if (!isActive()) return false;
            const reason = reasonToReview(files[0]);
            if (reason === "recent-activity") recentlyEdited.add(files[0].moduleId);
            return !reason;
          };
          try {
            if (await runBackupTask(async () => isActive() && applyAutomaticBackupEdits(folder, splitByHeading, files, canCommit))) {
              await resolveBackupFiles(folder, files, true);
            }
          } catch (error) {
            console.warn("Could not apply the backup automatically.", error);
          }
        }
        if (!isActive()) return;
        const remaining = (await readBackupEdits(folder, true)).filter(file => ready.some(candidate =>
          candidate.path === file.path && candidate.hash === file.hash));
        const files = (await buildBackupReview(remaining)).map(file =>
          file.kind === "note" && recentlyEdited.has(file.moduleId) ? { ...file, recentActivity: true } : file);
        if (files.length && isActive()) {
          for (const file of files) offered.set(file.path, file.hash);
          backupReview.setState(() => ({ folder, files }));
        }
      } catch (error) {
        if (active) console.warn("Could not check the local backup for edits.", error);
      } finally {
        if (active) timer = window.setTimeout(() => void poll(), 2_000);
      }
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [folder, splitByHeading]);
}

export function BackupEditsDialog() {
  useAutomaticBackupEdits();
  const review = useSelector(backupReview, state => state);
  return review && <Review {...review} />;
}

function Review({ folder, files }: { folder: string; files: BackupReviewFile[] }) {
  const [finished, setFinished] = useState<string[]>([]);
  const remaining = files.filter(file => !finished.includes(file.path));
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<NoteFile[] | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [applied, setApplied] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const appliedEditor = useRef<HTMLElement | null>(null);
  const navigate = useNavigate();
  const { activeEditor } = useActiveEditor();
  const close = () => backupReview.setState(() => null);

  async function apply(notes: NoteFile[]) {
    setError(null);
    setBusy(true);
    try {
      await navigate({ to: "/$moduleId", params: { moduleId: notes[0].moduleId } });
      setPending(notes);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  async function updateBackup(selected: readonly BackupReviewFile[], afterApply = false) {
    setError(null);
    setBusy(true);
    try {
      const results = await resolveBackupFiles(folder, selected);
      const resolved = results.filter(result => result.error === null).map(result => result.path);
      const problems = results.flatMap(result => result.error ? [`${result.path}\n${result.error}`] : []);
      if (resolved.length) {
        const shown = new Map(shownEdits(folder));
        for (const path of resolved) shown.delete(path);
        rememberEdits(folder, shown);
        toast.dismiss(toastId);
      }
      setFinished(current => [...current, ...resolved]);
      if (problems.length) {
        setError((afterApply ? "Note edits applied. " : "") + problems.join("\n"));
      } else if (remaining.every(file => resolved.includes(file.path))) {
        const editor = appliedEditor.current;
        close();
        if (editor) requestAnimationFrame(() => editor.focus({ preventScroll: true }));
      }
    } catch (error) {
      setError((afterApply ? "Note edits applied. " : "") + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  useEffect(() => {
    if (!pending || activeEditor?.moduleId !== pending[0].moduleId ||
      (!activeEditor.isReady && !activeEditor.loadError)) return;
    setPending(null);
    const editor = activeEditor;
    void (async () => {
      try {
        if (editor.loadError) throw editor.loadError;
        await recheckBackupFiles(folder, pending);
        applyBackupHunks(editor.editor, pending);
        appliedEditor.current = editor.editor.view.dom;
        setApplied(current => [...current, ...pending.map(file => file.path)]);
        await updateBackup(pending, true);
      } catch (error) {
        setError(error instanceof Error ? error.message : String(error));
        setBusy(false);
      }
    })();
  }, [pending, activeEditor]);

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy) close(); }}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-xl" showCloseButton={!busy} finalFocus={() => appliedEditor.current ?? true}>
        <DialogHeader>
          <DialogTitle>Backup edits</DialogTitle>
          <DialogDescription aria-live="polite">
            {busy ? "Updating backup…" : remaining.length ? "Apply safe edits to Memnoter or reset the backup file to match your notes." : "No edits found in the backup."}
          </DialogDescription>
        </DialogHeader>
        {remaining.length > 0 && (
          <ul aria-label="Edited files" className="flex max-h-[min(60vh,36rem)] min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain">
            {remaining.map(file => {
              const alreadyApplied = applied.includes(file.path);
              const applicable = file.kind === "note" && !alreadyApplied ? applicableCount(file) : 0;
              const section = file.kind === "note" ? file.input.section : undefined;
              const batch = file.kind !== "note" || !applicable ? []
                : section ? remaining.filter((candidate): candidate is NoteFile =>
                  candidate.kind === "note" && candidate.moduleId === file.moduleId &&
                  candidate.input.section?.revision === section.revision && !applied.includes(candidate.path) && applicableCount(candidate) > 0)
                : [file];
              const discardsEdits = batch[0] === file && batch.some(note => applicableCount(note) < note.hunks.length);
              const missing = file.kind === "read-only" && file.missing;
              const conflict = file.kind === "note" && file.conflict;
              const reviewReason = conflict ? backupReviewCopy.conflict
                : file.kind === "note" && file.recentActivity ? backupReviewCopy.recentActivity : null;
              const status = alreadyApplied ? "Note edits applied. The backup still needs updating."
                : file.kind === "read-only" ? file.reason
                : !file.hunks.length ? "The Markdown content already matches the note."
                : !applicable ? "These edits cannot be safely applied."
                : discardsEdits && batch.length > 1 ? "Apply all replaces these backup files. Edits that cannot be safely applied will be discarded."
                : applicable < file.hunks.length ? "Apply saves safe edits and replaces the backup file. Other edits in this file will be discarded." : null;
              return (
                <li key={file.path} className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div className="min-w-0 flex-1 basis-48">
                    {file.title !== file.path && <div className="wrap-anywhere font-medium">{file.title}</div>}
                    <div className={file.title === file.path ? "wrap-anywhere font-medium" : "wrap-anywhere text-xs text-muted-foreground"}>{file.path}</div>
                    {reviewReason && confirming !== file.path &&
                      <p className="mt-1 text-sm text-muted-foreground">{reviewReason}</p>}
                    {status && confirming !== file.path && <p className={discardsEdits ? "mt-1 text-sm text-destructive" : "mt-1 text-sm text-muted-foreground"}>{status}</p>}
                  </div>
                  <div className={confirming === file.path ? "hidden" : "flex min-w-0 flex-wrap gap-1"}>
                    {alreadyApplied ? (
                      <Button size="sm" variant="outline" disabled={busy || confirming !== null}
                        onClick={() => void updateBackup([file], true)}>Retry backup update</Button>
                    ) : (
                      <Button size="sm" variant="ghost" aria-label={`${missing ? "Restore" : "Reset"} backup ${file.path}`}
                        disabled={busy || confirming !== null} onClick={() => setConfirming(file.path)}>
                        {missing ? "Restore backup" : conflict ? "Keep Memnoter" : "Reset backup"}
                      </Button>
                    )}
                    {batch[0] === file && (
                      <Button size="sm"
                        aria-label={batch.length === 1 ? `Apply ${file.path}` : `Apply all ${batch.length} files for ${file.title}`}
                        disabled={busy || confirming !== null} onClick={() => void apply(batch)}>
                        {batch.length === 1 ? conflict ? "Use backup edits" : "Apply" : `Apply all ${batch.length}`}
                      </Button>
                    )}
                  </div>
                  {file.kind === "note" && !!file.hunks.length && confirming !== file.path && (
                    <details className="w-full text-sm" open={conflict || undefined}>
                      <summary className="cursor-pointer">Show changes</summary>
                      {file.hunks.map((hunk, index) => (
                        <div key={index} className="mt-2 flex flex-col gap-1">
                          {hunk.before && <pre aria-label="In Memnoter" className="whitespace-pre-wrap break-words">− {hunk.before}</pre>}
                          {hunk.after && <pre aria-label="In the backup" className="whitespace-pre-wrap break-words">+ {hunk.after}</pre>}
                          {hunk.reason && <p className="text-muted-foreground">{hunk.reason}</p>}
                        </div>
                      ))}
                    </details>
                  )}
                  {confirming === file.path && (
                    <div className="flex w-full flex-wrap items-center justify-end gap-2 pt-1">
                      <p role="alert" className="min-w-0 flex-1 basis-48 text-sm">
                        {missing
                          ? "Restore this backup file from Memnoter if the note still uses this path?"
                          : "Discard edits to this file? Memnoter will replace it or remove it if it no longer belongs in the backup."}
                      </p>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(null)}>Cancel</Button>
                      <Button size="sm" variant="destructive" disabled={busy}
                        onClick={() => void updateBackup([file])}>
                        {missing ? "Confirm restore" : "Confirm reset"}
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {error && <p role="alert" className="max-h-[25dvh] overflow-y-auto overscroll-contain whitespace-pre-line text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}

function canApplyAutomatically(file: BackupReviewFile): file is NoteFile {
  return file.kind === "note" && !file.conflict && file.hunks.length > 0 && file.hunks.every(hunk => !hunk.reason);
}

function applicableCount(note: NoteFile) {
  return note.hunks.filter(hunk => !hunk.reason).length;
}
