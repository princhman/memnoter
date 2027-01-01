import { LabFeature } from "@/components/settings/lab-feature";
import { NoteOutlineLabs, SidebarHeadingDepthSetting } from "@/components/settings/note-outline-section";
import { AgentsSection } from "@/components/settings/agents-section";
import { useEffect, useRef, useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { Input } from "@/components/ui/input";
import { SettingSwitch } from "@/components/settings/setting-switch";
import { settingsCopy, studyCopy, type SettingCopy } from "@/components/settings/settings-copy";
import { ModulePicker } from "@/components/module-picker";
import { appStore, setAutoCorrectPastedImages, setHideClozeHighlights, setSwipeToNavigate, setReadAloud, setTodoDeadlines } from "@/lib/store";
import { createFileRoute } from "@tanstack/react-router";
import { ArrowDownUp, Compass, FlaskConical, Info, Layers, ListTodo, PencilLine, RefreshCw, Search, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useIsMutating, useMutation } from "@tanstack/react-query";
import AboutSection from "@/components/settings/about-section";
import LocalBackupSection from "@/components/settings/local-backup-section";
import BackupsSection from "@/components/settings/backups-section";
import ReviewSection from "@/components/settings/review-section";
import SpellingSection from "@/components/settings/spelling-section";
import { ParagraphSpacingSetting } from "@/components/settings/paragraph-spacing-section";
import LectureSection from "@/components/settings/lecture-section";
import { canRecordLectures } from "@/lib/lecture";
import { capabilities, isSecondaryWindow, isTauri, call } from "@/lib/backend";
import { IS_MAC } from "@/lib/platform";
import { toast } from "sonner";
import SyncSection from "@/components/settings/sync-section";
import { IMPORT_ANKI_EVENT, requestApp } from "@/lib/app-events";
import { requestCardExport } from "@/lib/card-export";

export const Route = createFileRoute("/settings")({
  component: Settings,
});

const settingsSections = [
  { id: "sync-backups", label: "Sync & backups", icon: RefreshCw },
  { id: "navigation", label: "Navigation", icon: Compass },
  { id: "editor", label: "Editor", icon: PencilLine },
  { id: "todo", label: "Todo", icon: ListTodo },
  { id: "review", label: "Review", icon: Layers },
  { id: "import-export", label: "Import and export", icon: ArrowDownUp },
  { id: "labs", label: "Labs", icon: FlaskConical },
  { id: "about", label: "About", icon: Info },
] as const;

type SettingsSection = (typeof settingsSections)[number]["id"];

const moduleSettings = [settingsCopy.numbering, settingsCopy.sidebar, settingsCopy.foldable];
const lectureSettings = [settingsCopy.lecture, settingsCopy.lectureName, settingsCopy.lectureFolder];
const hasSwipeSetting = IS_MAC && isTauri();
const cardTransfers = [
  ...(capabilities.folderImport ? [{ setting: settingsCopy.importCards, button: "Import…", run: () => requestApp(IMPORT_ANKI_EVENT) }] : []),
  ...(isTauri() ? [{ setting: settingsCopy.exportCards, button: "Export…", run: () => requestCardExport() }] : []),
];

function settingsIndex(secondary: boolean, adaptImages: boolean): Record<SettingsSection, SettingCopy[]> {
  const copy = settingsCopy;
  return {
    "sync-backups": [
      secondary ? copy.mainSync : copy.sync,
      ...(capabilities.localBackup ? [copy.localBackup, copy.automaticBackup, copy.splitBackup, copy.checkBackup] : []),
      ...(secondary ? [] : [copy.backups, copy.backupNow]),
    ],
    navigation: [...(hasSwipeSetting ? [copy.swipe] : []), ...(isTauri() ? [copy.sidebarHeadingDepth] : []), ...moduleSettings],
    editor: [...(isTauri() ? [copy.paragraphSpacing, copy.hideClozeHighlights] : []), copy.images, ...(adaptImages ? [copy.adaptExistingImages] : []), ...(capabilities.spelling ? [copy.spelling] : [])],
    todo: [copy.todoDeadlines],
    review: [...(isTauri() ? Object.values(studyCopy) : []), copy.autoplayAudio, copy.typeAnswer, copy.learnAhead, copy.skipToday],
    "import-export": cardTransfers.map(({ setting }) => setting),
    labs: [
      ...(import.meta.env.DEV && IS_MAC && isTauri() ? [copy.readAloud] : []),
      ...(isTauri() ? [copy.agentChat, copy.agentDefault, copy.agentAccount, copy.agentApproval, copy.noteOutline] : []),
      ...(canRecordLectures() ? lectureSettings : []),
    ],
    about: [copy.about],
  };
}

const adaptImagesKey = ["adapt-existing-images"] as const;

function ImageAdaptationSettings({ enabled }: { enabled: boolean }) {
  const pending = useIsMutating({ mutationKey: adaptImagesKey }) > 0;
  const adapt = useMutation({
    mutationKey: adaptImagesKey,
    mutationFn: async () => (await import("@/lib/adapt-existing-images")).adaptExistingImages(),
    onError: error => toast.error("Could not adapt existing images", { description: error.message }),
  });
  const action = settingsCopy.adaptExistingImages;

  return (
    <div className="flex flex-col items-start gap-3">
      <div className="w-full">
        <SettingSwitch setting={settingsCopy.images} checked={enabled} disabled={pending}
          onCheckedChange={setAutoCorrectPastedImages} />
      </div>
      {enabled && (
        <div className="flex flex-col items-start gap-1">
          <Button id={action.id} type="button" variant="outline" size="sm" className="h-auto min-h-7 max-w-full whitespace-normal" disabled={pending}
            aria-busy={pending} aria-describedby={`${action.id}-scope`} onClick={() => adapt.mutate()}>
            {pending ? "Adapting images…" : action.label}
          </Button>
          <p id={`${action.id}-scope`} className="text-sm text-muted-foreground">{action.description}</p>
        </div>
      )}
    </div>
  );
}

const LAST_SECTION_KEY = "settings:last-section";

// Settings reopens on the section the reader was last in.
function lastSection(): SettingsSection {
  try {
    const stored = localStorage.getItem(LAST_SECTION_KEY);
    const section = settingsSections.find(section => section.id === stored);
    if (section && (section.id !== "labs" || isTauri())) return section.id;
  } catch { /* Storage may be unavailable. */ }
  return "sync-backups";
}

function Settings() {
  const [activeSection, setActiveSection] = useState<SettingsSection>(lastSection);
  const [visitedSections, setVisitedSections] = useState<ReadonlySet<SettingsSection>>(
    () => new Set([activeSection]),
  );
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string>();
  const contentPane = useRef<HTMLDivElement>(null);
  const selectSection = (id: SettingsSection, settingId?: string) => {
    if (contentPane.current) contentPane.current.scrollTop = 0;
    setQuery("");
    setTarget(settingId);
    setActiveSection(id);
    try { localStorage.setItem(LAST_SECTION_KEY, id); } catch { /* Storage may be unavailable. */ }
    setVisitedSections(visited => visited.has(id) ? visited : new Set([...visited, id]));
  };
  const autoCorrectPastedImages = useSelector(appStore, state => state.autoCorrectPastedImages);
  const swipeToNavigate = useSelector(appStore, state => state.swipeToNavigate);
  const [voice, setVoice] = useState(() => localStorage.getItem("pdf-speech-voice") ?? "alba");
  const readAloud = useSelector(appStore, state => state.readAloud);
  const todoDeadlines = useSelector(appStore, state => state.todoDeadlines);
  const hideClozeHighlights = useSelector(appStore, state => state.hideClozeHighlights);
  const secondary = isSecondaryWindow();
  const terms = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const searching = terms.length > 0;
  const index = searching ? settingsIndex(secondary, autoCorrectPastedImages) : undefined;
  const availableSections = settingsSections.filter(section => section.id === "labs" ? isTauri() : section.id !== "import-export" || cardTransfers.length);
  const matches = index ? availableSections.flatMap(section => {
    const match = (value: string) => terms.every(term => value.toLocaleLowerCase().includes(term));
    if (match(section.label)) return [{ ...section, entries: index[section.id], matchSection: true }];
    const entries = index[section.id].filter(item => match(`${section.label} ${item.label} ${item.description ?? ""} ${item.keywords ?? ""}`));
    return entries.length ? [{ ...section, entries, matchSection: false }] : [];
  }) : [];

  const matchedSettings = new Set(matches.flatMap(section => section.entries.map(entry => entry.id)));
  const showSetting = (...settings: SettingCopy[]) => !searching || settings.some(setting => matchedSettings.has(setting.id));
  const showSection = (id: SettingsSection) => searching ? matches.some(section => section.id === id) : activeSection === id;
  const searchHeading = (id: SettingsSection) => searching && <h2 className="mb-4 text-sm font-medium text-muted-foreground">{settingsSections.find(section => section.id === id)?.label}</h2>;

  useEffect(() => {
    if (!target) return;
    const element = document.getElementById(target) ?? document.getElementById(`settings-section-${activeSection}`);
    element?.scrollIntoView({ block: "nearest" });
    const control = element?.matches("button, input, select") ? element
      : element?.closest("label")?.querySelector<HTMLElement>("button, input, select, [role=switch]");
    if (element && !control) element.tabIndex = -1;
    (control ?? element)?.focus({ preventScroll: true });
    setTarget(undefined);
  }, [activeSection, target]);

  return (
    <div className="@container mx-auto h-full w-full max-w-(--page-width) sm:px-4">
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 @min-[36rem]:h-full @min-[36rem]:grid-cols-[11rem_minmax(0,1fr)] @min-[36rem]:grid-rows-[minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-2 @min-[36rem]:-m-1 @min-[36rem]:max-h-full @min-[36rem]:overflow-y-auto @min-[36rem]:p-1">
          <div className="relative w-full @min-[36rem]:max-w-44">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2 size-4 text-muted-foreground" />
            <Input type="search" aria-label="Search settings" placeholder="Search settings" value={query}
              onChange={event => {
                if (contentPane.current) contentPane.current.scrollTop = 0;
                setQuery(event.target.value);
              }}
              onKeyDown={event => { if (event.key === "Escape" && query) setQuery(""); }}
              className="bg-muted pl-9" />
          </div>
          <nav aria-label="Settings sections" className="flex flex-wrap gap-1 @min-[36rem]:flex-col">
            {availableSections.map(({ id, label, icon: Icon }) => (
              <Button
                key={id}
                id={`settings-nav-${id}`}
                type="button"
                size="sm"
                variant={!searching && activeSection === id ? "pressed" : "ghost"}
                aria-current={!searching && activeSection === id ? "true" : undefined}
                aria-controls={`settings-section-${id}`}
                className="justify-start aria-current:bg-accent aria-current:text-link"
                onClick={() => selectSection(id)}
              >
                <Icon aria-hidden />
                {label}
              </Button>
            ))}
          </nav>
        </div>
        <div ref={contentPane} className="@container flex min-w-0 flex-col gap-8 pb-16 [overflow-wrap:anywhere] [&>section]:shrink-0 @min-[36rem]:h-full @min-[36rem]:overflow-y-auto @min-[36rem]:overscroll-contain @min-[36rem]:[scrollbar-gutter:stable]">
          {searching && matches.length === 0 && <p role="status" className="text-sm text-muted-foreground">No settings match “{query.trim()}”.</p>}
          <section id="settings-section-sync-backups" aria-labelledby="settings-nav-sync-backups" tabIndex={-1} hidden={!showSection("sync-backups")}>
            {searchHeading("sync-backups")}
            <div className="flex flex-col gap-8">
              <div hidden={!showSetting(settingsCopy.sync, settingsCopy.mainSync)}>{secondary ? (
                <Button id={settingsCopy.mainSync.id} variant="outline" size="sm" className="h-auto min-h-7 max-w-full self-start whitespace-normal" onClick={() => {
                  void call("show_main_settings").catch(error => toast.error(error.message));
                }}>
                  {settingsCopy.mainSync.label}
                </Button>
              ) : <SyncSection />}</div>
              {capabilities.localBackup && <div hidden={!showSetting(settingsCopy.localBackup, settingsCopy.automaticBackup, settingsCopy.splitBackup, settingsCopy.checkBackup)}><LocalBackupSection /></div>}
              {!secondary && <div hidden={!showSetting(settingsCopy.backups, settingsCopy.backupNow)}><BackupsSection /></div>}
            </div>
          </section>
          <section id="settings-section-navigation" aria-labelledby="settings-nav-navigation" tabIndex={-1} hidden={!showSection("navigation")}>
            {searchHeading("navigation")}
            {(visitedSections.has("navigation") || (searching && showSection("navigation"))) && <div className="flex flex-col gap-8">
              {hasSwipeSetting && showSetting(settingsCopy.swipe) && <SettingSwitch setting={settingsCopy.swipe} checked={swipeToNavigate}
                onCheckedChange={setSwipeToNavigate} />}
              {isTauri() && showSetting(settingsCopy.sidebarHeadingDepth) && <SidebarHeadingDepthSetting />}
              {showSetting(...moduleSettings) && <ModulePicker />}
            </div>}
          </section>
          <section id="settings-section-editor" aria-labelledby="settings-nav-editor" tabIndex={-1} hidden={!showSection("editor")}>
            {searchHeading("editor")}
            {(visitedSections.has("editor") || (searching && showSection("editor"))) && <div className="flex flex-col gap-8">
              {isTauri() && showSetting(settingsCopy.paragraphSpacing) && <ParagraphSpacingSetting />}
              {isTauri() && showSetting(settingsCopy.hideClozeHighlights) && <SettingSwitch setting={settingsCopy.hideClozeHighlights} checked={hideClozeHighlights}
                onCheckedChange={setHideClozeHighlights} />}
              {showSetting(settingsCopy.images, settingsCopy.adaptExistingImages) && <ImageAdaptationSettings enabled={autoCorrectPastedImages} />}
              {showSetting(settingsCopy.spelling) && <SpellingSection />}
            </div>}
          </section>
          <section id="settings-section-todo" aria-labelledby="settings-nav-todo" tabIndex={-1} hidden={!showSection("todo")}>
            {searchHeading("todo")}
            <SettingSwitch setting={settingsCopy.todoDeadlines} checked={todoDeadlines} onCheckedChange={setTodoDeadlines} />
          </section>
          <section id="settings-section-review" aria-labelledby="settings-nav-review" tabIndex={-1} hidden={!showSection("review")}>
            {searchHeading("review")}
            {(visitedSections.has("review") || (searching && showSection("review"))) && <ReviewSection settingIds={searching ? matchedSettings : undefined} />}
          </section>
          {cardTransfers.length > 0 && <section id="settings-section-import-export" aria-labelledby="settings-nav-import-export"
            tabIndex={-1} hidden={!showSection("import-export")}>
            {searchHeading("import-export")}
            <div className="flex flex-col gap-3">
              {cardTransfers.filter(({ setting }) => showSetting(setting)).map(({ setting, button, run }) => (
                <div key={setting.id} className="flex items-center justify-between gap-3 text-sm">
                  <span>{setting.label}</span>
                  <Button id={setting.id} aria-label={setting.label} size="sm" variant="secondary" onClick={run}>{button}</Button>
                </div>
              ))}
            </div>
          </section>}
          {isTauri() && <section id="settings-section-labs" aria-labelledby="settings-nav-labs" tabIndex={-1} hidden={!showSection("labs")}>
            {searchHeading("labs")}
            <div className="flex flex-col gap-4">
              {!searching && <p className="text-sm text-muted-foreground">New features you can try early. They are off until you turn them on, and may change.</p>}
              {import.meta.env.DEV && IS_MAC && showSetting(settingsCopy.readAloud) && <LabFeature setting={settingsCopy.readAloud} icon={Volume2} checked={readAloud} onCheckedChange={setReadAloud}>
                {readAloud && <label className="flex items-center justify-between gap-4">Voice
                  <select className="form-menu-select min-h-8 rounded-lg bg-muted px-2.5 text-sm" value={voice} onChange={event => {
                    setVoice(event.target.value);
                    localStorage.setItem("pdf-speech-voice", event.target.value);
                  }}>
                    <option value="alba">Alba</option>
                    <option value="charles">Charles</option>
                  </select>
                </label>}
              </LabFeature>}
              {showSetting(settingsCopy.noteOutline) && <NoteOutlineLabs />}
              <AgentsSection visible={setting => showSetting(setting)} shown={showSection("labs")} />
              {canRecordLectures() && (visitedSections.has("labs") || searching) && showSetting(...lectureSettings) && <LectureSection />}
            </div>
          </section>}
          <section id="settings-section-about" aria-labelledby="settings-nav-about" tabIndex={-1} hidden={!showSection("about")}>
            {searchHeading("about")}
            {(visitedSections.has("about") || (searching && showSection("about"))) && <AboutSection />}
          </section>
        </div>
      </div>
    </div>
  );
}
