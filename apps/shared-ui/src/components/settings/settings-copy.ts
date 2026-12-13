import { LEARN_AHEAD_MS } from "@/lib/fsrs";

export type SettingCopy = {
  id: string;
  label: string;
  description?: string;
};

function setting(id: string, label: string, description?: string): SettingCopy {
  return { id: `setting-${id}`, label, description };
}

export const settingsCopy = {
  numbering: setting("numbering", "Chapter numbering",
    "Number headings (1, 1.1, 2 …) in a module's notes and outline. The numbers are only shown on screen and never added to the note text."),
  sidebar: setting("sidebar", "Sections in the sidebar",
    "Show H1 headings beneath this module. Click a heading to focus on its section."),
  foldable: setting("foldable", "Foldable blocks in the outline",
    "List each foldable block's title under its heading when you hover the outline."),
  swipe: setting("swipe", "Swipe to navigate",
    "Swipe horizontally on the trackpad to go back or forward."),
  images: setting("images", "Automatically adapt images to background",
    "Blend compatible images into the note background when you paste or drop them."),
  adaptExistingImages: setting("adapt-existing-images", "Adapt existing images",
    "Adapt saved still images in notes across all modules."),
  spelling: setting("spelling", "Spelling language",
    "The language the editor checks spelling in. Changes apply after you quit and reopen Memnoter."),
  learnAhead: setting("learn-ahead", "Learn ahead",
    `When no card is due, show one due in the next ${LEARN_AHEAD_MS / 60_000} minutes instead of waiting for it, as Anki does.`),
  skipToday: setting("skip-today", "Skip cards added to this device today",
    "Unreviewed cards first indexed on this device today become available after local midnight, including cards from older synced notes."),
  sync: setting("sync", "Sync",
    "Keep your notes up to date on your Mac, iPad and iPhone. Notes are end-to-end encrypted."),
  webSync: setting("sync", "Sync",
    "Keep your notes up to date on the web and on your Mac, iPad and iPhone. Notes are end-to-end encrypted."),
  mainSync: setting("main-sync", "Open sync and backups in main window"),
  localBackup: setting("local-backup", "Local backup",
    "Export Markdown, images and PDFs to a Memnoter Backup folder every 10 minutes while the app is open."),
  automaticBackup: setting("automatic-backup", "Automatic backup"),
  splitBackup: setting("split-backup", "Split notes into files at top-level (H1) headings"),
  checkBackup: setting("check-backup", "Check backup for edits"),
  backups: setting("backups", "Backups",
    "A backup is made once a day when the app opens, and the newest 7 are kept."),
  backupNow: setting("backup-now", "Back up now"),
  webBackups: setting("backups", "Backups", "Download a copy of your notes, flashcards and files as a ZIP archive."),
  exportBackup: setting("export-backup", "Export backup"),
  restoreBackupFile: setting("restore-backup-file", "Restore from file…"),
  about: setting("about", "About", "Memnoter version and build"),
};
