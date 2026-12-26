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

export const settingsCopy = {
  agentChat: setting("agent-chat", "Agent chat", "Chat with Claude Code or Codex about your notes, cards and files, using your own login. What the agent reads is sent to Anthropic or OpenAI.", "AI assistant ACP"),
  agentDefault: setting("agent-default", "Agent", undefined, "default Claude Codex"),
  agentAccount: setting("agent-account", "Account", undefined, "sign in login Claude Codex"),
  agentApproval: setting("agent-approval", "Ask before changes", "When the agent needs your approval.", "approval permission delete"),
  numbering: setting("numbering", "Chapter numbering",
    "Number headings (1, 1.1, 2 …) in a module's notes and outline. The numbers are only shown on screen and never added to the note text."),
  sidebar: setting("sidebar", "Sections in the sidebar",
    "Show H1 headings beneath this module. Click a heading to focus on its section."),
  foldable: setting("foldable", "Foldable blocks in the outline",
    "List each foldable block's title under its heading when you hover the outline."),
  swipe: setting("swipe", "Swipe to navigate",
    "Swipe horizontally on the trackpad to go back or forward."),
  references: setting("references", "References",
    "Keep each module’s sources, and import and export them as BibTeX.", "citations bibliography bibtex doi apa"),
  pairing: setting("pairing", "Browser extension",
    "Paste this pairing token into the Memnoter extension to save pages from your browser. Regenerate it to disconnect.", "token pair references save page"),
  savedPagesPlace: setting("saved-pages-place", "Show saved pages in",
    "Among the files, or in a list under each module’s references."),
  citationStyle: setting("citation-style", "Citation style",
    "How this device writes citations and bibliographies. Notes change to it as you open them.", "apa mla chicago harvard ieee vancouver format bibliography"),
  images: setting("images", "Automatically adapt images to background",
    "Blend compatible images into the note background when you paste or drop them."),
  adaptExistingImages: setting("adapt-existing-images", "Adapt existing images",
    "Adapt saved still images in notes across all modules."),
  spelling: setting("spelling", "Spelling language",
    "The language the editor checks spelling in. Changes apply after you quit and reopen Memnoter."),
  learnAhead: setting("learn-ahead", "Learn ahead",
    `When no card is due, show one up to ${LEARN_AHEAD_MS / 60_000} minutes early. This also applies to learning cards with Whole day at once.`),
  autoplayAudio: setting("autoplay-audio", "Play audio automatically"),
  typeAnswer: setting("type-answer", "Type the answer",
    "Basic and cloze cards get a box for your answer. Enter shows the card and compares the two."),
  skipToday: setting("skip-today", "Skip cards added to this device today",
    "Hold new cards first indexed on this device until the next study day, even if there is room under the daily limit."),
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
  importCards: setting("import-cards", "Import cards", undefined, "Anki APKG COLPKG RemNote Quizlet CSV TSV"),
  exportCards: setting("export-cards", "Export cards", undefined, "Anki APKG CSV"),
  about: setting("about", "About", "Memnoter version and build", "Beta Send feedback Report GitHub issue Support Privacy Policy"),
};

export const studyCopy = {
  newPerDay: setting("new-per-day", "New cards per day", "Clear either field for no limit."),
  reviewsPerDay: setting("reviews-per-day", "Reviews per day"),
  wholeDayAtOnce: setting("whole-day", "Whole day at once", "Show all of today’s scheduled reviews as soon as the study day starts."),
  dayStartHour: setting("day-start", "Day starts at", "Daily limits reset at this time."),
  burySiblings: setting("bury-siblings", "Keep related cards apart until tomorrow"),
  desiredRetention: setting("retention", "Target retention", "A higher target helps you remember more and adds reviews. Changes apply to future intervals."),
  newCardOrder: setting("new-card-order", "New card order"),
  leechAction: setting("leech-action", "Cards you often forget", "Choose what happens when a card reaches the lapse threshold."),
  leechThreshold: setting("leech-threshold", "Leech threshold"),
  maxInterval: setting("longest-interval", "Longest interval"),
  anki: setting("anki-study-defaults", "Use Anki study settings"),
};
