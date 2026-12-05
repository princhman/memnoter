import { useState } from "react";
import { useSelector } from "@tanstack/react-store";
import { Switch } from "@/components/ui/switch";
import { appStore, setAutoCorrectPastedImages, setSwipeToNavigate } from "@/lib/store";
import { createFileRoute, useCanGoBack, useRouter } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
import AboutSection from "@/components/settings/about-section";
import LocalBackupSection from "@/components/settings/local-backup-section";
import BackupsSection from "@/components/settings/backups-section";
import NumberingSection from "@/components/settings/numbering-section";
import OutlineSection from "@/components/settings/outline-section";
import ReviewSection from "@/components/settings/review-section";
import SpellingSection from "@/components/settings/spelling-section";
import { capabilities, isSecondaryWindow, isTauri, call } from "@/lib/backend";
import { IS_MAC } from "@/lib/platform";
import { toast } from "sonner";
import SyncSection from "@/components/settings/sync-section";

export const Route = createFileRoute("/settings")({
  component: Settings,
});

const settingsSections = [
  { id: "sync-backups", label: "Sync & backups" },
  { id: "navigation", label: "Navigation" },
  { id: "editor", label: "Editor" },
  { id: "review", label: "Review" },
  { id: "about", label: "About" },
] as const;

type SettingsSection = (typeof settingsSections)[number]["id"];

function Settings() {
  const [activeSection, setActiveSection] = useState<SettingsSection>("sync-backups");
  const [visitedSections, setVisitedSections] = useState<ReadonlySet<SettingsSection>>(
    () => new Set(["sync-backups"]),
  );
  const selectSection = (id: SettingsSection) => {
    setActiveSection(id);
    setVisitedSections(visited => visited.has(id) ? visited : new Set([...visited, id]));
  };
  const autoCorrectPastedImages = useSelector(appStore, state => state.autoCorrectPastedImages);
  const swipeToNavigate = useSelector(appStore, state => state.swipeToNavigate);
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const goBack = () => {
    if (canGoBack) router.history.back();
    else void router.navigate({ to: "/", replace: true });
  };

  const secondary = isSecondaryWindow();
  return (
    <div className="@container mx-auto flex max-w-3xl flex-col gap-6 px-4 pb-16">
      <div className="flex items-center gap-2">
        <IconTooltip label="Back">
          <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={goBack}><ArrowLeft /></Button>
        </IconTooltip>
        <h1 className="text-xl font-semibold">Settings</h1>
      </div>
      <div className="grid gap-6 @min-[36rem]:grid-cols-[9rem_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="flex flex-wrap gap-1 self-start @min-[36rem]:sticky @min-[36rem]:top-4 @min-[36rem]:flex-col">
          {settingsSections.map(({ id, label }) => (
            <Button
              key={id}
              id={`settings-nav-${id}`}
              type="button"
              size="sm"
              variant={activeSection === id ? "pressed" : "ghost"}
              aria-current={activeSection === id ? "true" : undefined}
              aria-controls={`settings-section-${id}`}
              className="justify-start"
              onClick={() => selectSection(id)}
            >
              {label}
            </Button>
          ))}
        </nav>
        <div className="min-w-0">
          <section id="settings-section-sync-backups" aria-labelledby="settings-nav-sync-backups" hidden={activeSection !== "sync-backups"}>
            <div className="flex flex-col gap-8">
              {secondary ? (
                <Button variant="outline" className="h-auto min-h-8 self-start whitespace-normal" onClick={() => {
                  void call("show_main_settings").catch(error => toast.error(error.message));
                }}>
                  Open sync and backups in main window
                </Button>
              ) : <SyncSection />}
              {capabilities.localBackup && <LocalBackupSection />}
              {!secondary && <BackupsSection />}
            </div>
          </section>
          <section id="settings-section-navigation" aria-labelledby="settings-nav-navigation" hidden={activeSection !== "navigation"}>
            {visitedSections.has("navigation") && <div className="flex flex-col gap-8">
              {IS_MAC && isTauri() && (
                <section>
                  <label className="flex items-start justify-between gap-4">
                    <div className="flex flex-col gap-1">
                      <h2 className="font-medium">Swipe to navigate</h2>
                      <p className="text-sm text-muted-foreground">
                        Swipe horizontally on the trackpad to go back or forward.
                      </p>
                    </div>
                    <Switch checked={swipeToNavigate} onCheckedChange={setSwipeToNavigate} />
                  </label>
                </section>
              )}
              <NumberingSection />
              <OutlineSection />
            </div>}
          </section>
          <section id="settings-section-editor" aria-labelledby="settings-nav-editor" hidden={activeSection !== "editor"}>
            {visitedSections.has("editor") && <div className="flex flex-col gap-8">
              <section>
                <label className="flex items-start justify-between gap-4">
                  <div className="flex flex-col gap-1">
                    <h2 className="font-medium">Auto-correct pasted images</h2>
                    <p className="text-sm text-muted-foreground">
                      Adjust contrast and white balance when you paste or drop an image into a note.
                    </p>
                  </div>
                  <Switch checked={autoCorrectPastedImages} onCheckedChange={setAutoCorrectPastedImages} />
                </label>
              </section>
              <SpellingSection />
            </div>}
          </section>
          <section id="settings-section-review" aria-labelledby="settings-nav-review" hidden={activeSection !== "review"}>
            {visitedSections.has("review") && <ReviewSection />}
          </section>
          <section id="settings-section-about" aria-labelledby="settings-nav-about" hidden={activeSection !== "about"}>
            {visitedSections.has("about") && <AboutSection />}
          </section>
        </div>
      </div>
    </div>
  );
}
