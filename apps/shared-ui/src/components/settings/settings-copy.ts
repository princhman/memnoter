import { LEARN_AHEAD_MS } from "@/lib/fsrs";

export type SettingCopy = {
  id: string;
  label: string;
  description?: string;
  keywords?: string;
};

function setting(id: string, label: string, description?: string, keywords?: string): SettingCopy {
  return { id: `setting-${id}`, label, description, keywords };
}

const syncActions = "Sign in Sign out Email Send code Send new code Forgot your passphrase Turn on sync Retry Delete cloud data Delete account Delete sync account Enable PDF moves between modules Resume PDF move upgrade";

export const backupReviewCopy = {
  conflict: "Both the note and the backup file changed.",
  recentActivity: "Automatic apply paused because of recent activity in Memnoter.",
};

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
    "Keep your notes up to date across devices. Notes are end-to-end encrypted.", syncActions),
  mainSync: setting("main-sync", "Open sync and backups in main window", undefined, `${syncActions} Back up now Restore backup`),
  localBackup: setting("local-backup", "Local backup",
    "Export Markdown, images and PDFs to a Memnoter Backup folder every 10 minutes while the app is open.",
    "Choose folder Change folder"),
  automaticBackup: setting("automatic-backup", "Automatic backup"),
  splitBackup: setting("split-backup", "Split notes into files at top-level (H1) headings"),
  checkBackup: setting("check-backup", "Check backup for edits"),
  backups: setting("backups", "Backups",
    "Memnoter checks at startup and hourly while open. It keeps the newest seven backups and makes one if none exists or the latest is at least 24 hours old.",
    "Restore backup"),
  backupNow: setting("backup-now", "Back up now"),
  about: setting("about", "About", "Memnoter version and build", "Beta Send feedback Report GitHub issue Support Privacy Policy"),
};
