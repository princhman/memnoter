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
  readAloud: setting("read-aloud", "Read PDFs aloud",
    "Click the speaker in a PDF to listen from the current page or read just your selection. Pocket TTS generates English speech on this Mac.", "speech listen audio tts pdf read aloud"),
  noteOutline: setting("note-outline", "Open notes as a table of contents",
    "A note opens as a list of its sections. Open a section to read and edit it.", "outline contents sections focus"),
  sidebarHeadingDepth: setting("sidebar-heading-depth", "Headings shown in the sidebar",
    "Choose how many heading levels to show under an expanded note.", "top level 2 levels 3 levels all headings"),
  lecture: setting("lecture", "Lecture recording",
    "Record lectures from a note and transcribe them on this computer.", "audio transcript transcription microphone speech model"),
  lectureName: setting("lecture-name", "Recording name", undefined, "lecture title template date time number"),
  lectureFolder: setting("lecture-folder", "Folder", "In the Files of the module you record in. Missing folders are created.", "lecture recording save location template"),
  agentChat: setting("agent-chat", "Agent chat", "Chat with Claude Code or Codex about your notes, cards and files, using your own login. What the agent reads is sent to Anthropic or OpenAI.", "AI assistant ACP"),
  agentDefault: setting("agent-default", "Agent", undefined, "default Claude Codex"),
  agentAccount: setting("agent-account", "Account", undefined, "sign in login Claude Codex"),
  agentApproval: setting("agent-approval", "Ask before changes", "When the agent needs your approval.", "approval permission delete"),
  contentsPage: setting("contents-page", "Open notes as a table of contents",
    "This module's notes open as a list of their sections instead of the full note."),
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
  paragraphSpacing: setting("paragraph-spacing", "Space between paragraphs",
    "In notes and agent chat replies.", "line spacing paragraph gap compact relaxed"),
  todoDeadlines: setting("todo-deadlines", "Deadlines",
    "Give a todo a deadline as well as the day you plan to do it. It appears in Today when its deadline comes.", "todo due date task"),
  hideClozeHighlights: setting("hide-cloze-highlights", "Hide cloze highlights",
    "Show a cloze's highlight only while the cursor is on its line.", "flashcards cards underline background"),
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
  about: setting("about", "About", "Memnoter version and build", "Beta Contact us feedback Report GitHub issue Support Privacy Policy"),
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
