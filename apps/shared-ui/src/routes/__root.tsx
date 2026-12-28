import { Onboarding } from "@/components/onboarding";
import { onboardingAvailable } from "@/lib/onboarding";
import { useModuleSectionNavigation, useModuleSectionScope } from "@/components/module-section-menu";
import { createPortal } from "react-dom";
import { MentionProvider } from "@/components/mentions";
import { UpdateNotice } from "@/components/update-notice";
import { isShowingModule } from "@/lib/open-module";
import { AddPdf } from "@/components/add-pdf";
import { QUESTION_BANK_ACTIONS_SLOT } from "@/components/question-bank";
import { ReadAloud } from "@/components/read-aloud";
import { PdfHeaderActions } from "@/components/pdf-header-actions";
import { action, formatKeys } from "@/lib/shortcuts";
import { inReviewSession, REVIEW_SECTION_EVENT, type ReviewSearch } from "@/lib/review-resume";
import { useBackToReview, useOpenStatistics, useStatisticsShortcut } from "@/hooks/use-statistics";
import { BackupEditsDialog, notifyOfBackupEdits } from "@/components/settings/backup-edits-dialog";
import { useLocalBackup } from "@/lib/local-backup";
import { bootstrapNotes } from "@/lib/bootstrap";
import { createRootRoute, Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { startSync } from "@/lib/sync/manager";
import { MODULE_DELETED_REMOTELY_EVENT } from "@/lib/sync/apply-remote";
import AppSidebar from "@/components/app-sidebar";
import { isSecondaryWindow, isTauri, listen } from "@/lib/backend";
import { StudyMore } from "@/components/study-more";
import { requestStudyMore, studyMoreLabel } from "@/lib/study-more";
import { ModuleStudySettings } from "@/components/settings/module-study-settings";
import { ExportCards } from "@/components/export-cards";
import CreateModule from "@/components/create-module";
import { TodoCapture } from "@/components/todo/capture";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { useIsFullscreen } from "@/hooks/use-fullscreen";
import { IS_IPAD, IS_MAC } from "@/lib/platform";
import { useSectionNavigationShortcuts } from "@/hooks/use-section-navigation-shortcuts";
import { FileBreadcrumb } from "@/components/file-breadcrumb";
import { useAnyWorksheetOpen, WORKSHEET_ACTIONS_SLOT } from "@/lib/pdf-pane";
import { ModuleReviewButton } from "@/components/module-review-button";
import { AgentDock } from "@/components/agent/dock";
import { SidePanelButton } from "@/components/side-panel-tabs";
import { setSidePanelHeaderSlot, useDockedPanelWidth } from "@/lib/side-panel";
import { ActiveEditorProvider } from "@/lib/active-editor-context";
import { UndoRedo } from "@/components/undo-redo";
import { LectureButton } from "@/components/lecture-button";
import { useSavedRecordingToasts } from "@/lib/lecture";
import { FindBar } from "@/components/find-bar";
import { CommandPalette } from "@/components/command-palette";
import { IconTooltip } from "@/components/icon-tooltip";
import { ToolButton } from "@/components/ui/tool-button";
import { ArrowLeft, ArrowRight, ChartColumn, Layers, PanelsTopLeft, Play, Settings } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { appStore, setSidebarOpen } from "@/lib/store";
import SaveStatus from "@/components/save-status";
import CloseWhileRecording from "@/components/close-while-recording";
import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { registerCommand, useCommand } from "@/lib/commands";
import { NAVIGATE_BACK_EVENT, NAVIGATE_FORWARD_EVENT, OPEN_SETTINGS_EVENT, requestApp, usesNativeMenuShortcuts } from "@/lib/app-events";

const backAction = action("navigation.back");
const forwardAction = action("navigation.forward");

function NavigationButtons({ backToReview }: { backToReview?: () => void }) {
  const { history } = useRouter();
  const { navigation } = window as Window & {
    navigation?: EventTarget & { canGoBack: boolean; canGoForward: boolean };
  };
  const subscribe = useCallback((onChange: () => void) => {
    // TanStack batches pushState, so read browser history after it flushes.
    const unsubscribe = history.subscribe(() => queueMicrotask(onChange));
    navigation?.addEventListener("currententrychange", onChange);
    return () => {
      unsubscribe();
      navigation?.removeEventListener("currententrychange", onChange);
    };
  }, [history, navigation]);
  const getCanGoBack = useCallback(() =>
    history.canGoBack() && (navigation?.canGoBack ?? true), [history, navigation]);
  const getCanGoForward = useCallback(() =>
    // On older WebViews, the desktop window starts at the first router entry.
    navigation?.canGoForward ?? history.location.state.__TSR_index < history.length - 1, [history, navigation]);
  const canGoBack = useSyncExternalStore(subscribe, getCanGoBack);
  const canGoForward = useSyncExternalStore(subscribe, getCanGoForward);
  const goBack = useCallback(() => {
    if (backToReview) backToReview();
    else if (getCanGoBack()) history.back();
  }, [history, getCanGoBack, backToReview]);
  const goForward = useCallback(() => {
    if (getCanGoForward()) history.forward();
  }, [history, getCanGoForward]);

  const backPreview = useRef<HTMLDivElement>(null);
  const forwardPreview = useRef<HTMLDivElement>(null);
  const swipeToNavigate = useSelector(appStore, state => state.swipeToNavigate);
  useCommand({ ...backAction, icon: ArrowLeft, run: goBack });
  useCommand({ ...forwardAction, icon: ArrowRight, run: goForward });
  useEffect(() => {
    const hidePreview = () => {
      backPreview.current?.removeAttribute("data-tracking");
      forwardPreview.current?.removeAttribute("data-tracking");
    };
    const onSwipe = (event: Event) => {
      if (!appStore.state.swipeToNavigate) return;
      const { x, y, back, phase, progress } = (event as CustomEvent<{
        x: number;
        y: number;
        back: boolean;
        phase: "progress" | "cancel" | "commit";
        progress: number;
      }>).detail;
      if (phase !== "progress" || progress < 0.12) hidePreview();
      if (phase === "cancel" || (phase === "progress" && progress < 0.12)) return;
      const target = document.elementFromPoint(x, y);
      if (!(back ? getCanGoBack() : getCanGoForward())
        || !target || target.closest(".note-code-block, .tableWrapper, .pdf-viewer")) {
        hidePreview();
        return;
      }
      for (let element: Element | null = target; element; element = element.parentElement) {
        if (element.scrollWidth > element.clientWidth
          && /^(auto|scroll)$/.test(getComputedStyle(element).overflowX)) {
          hidePreview();
          return;
        }
      }
      if (phase === "commit") {
        if (back) goBack();
        else goForward();
        return;
      }
      const preview = back ? backPreview.current : forwardPreview.current;
      const opposite = back ? forwardPreview.current : backPreview.current;
      opposite?.removeAttribute("data-tracking");
      if (preview) {
        preview.style.setProperty("--swipe-progress", String(progress));
        preview.toggleAttribute("data-ready", progress >= 1);
        preview.setAttribute("data-tracking", "");
      }
    };
    window.addEventListener("memnoter:navigation-swipe", onSwipe);
    window.addEventListener("blur", hidePreview);
    window.addEventListener(NAVIGATE_BACK_EVENT, goBack);
    window.addEventListener(NAVIGATE_FORWARD_EVENT, goForward);
    return () => {
      window.removeEventListener("memnoter:navigation-swipe", onSwipe);
      window.removeEventListener("blur", hidePreview);
      window.removeEventListener(NAVIGATE_BACK_EVENT, goBack);
      window.removeEventListener(NAVIGATE_FORWARD_EVENT, goForward);
    };
  }, [getCanGoBack, getCanGoForward, goBack, goForward]);

  return (
    <div className="flex shrink-0 items-center" role="group" aria-label="Page navigation">
      <ToolButton label={backAction.title} hint={formatKeys(backAction.keys)} side="bottom" disabled={!canGoBack && !backToReview} onClick={goBack}>
        <ArrowLeft />
      </ToolButton>
      <ToolButton label={forwardAction.title} hint={formatKeys(forwardAction.keys)} side="bottom" disabled={!canGoForward} onClick={goForward}>
        <ArrowRight />
      </ToolButton>
      {swipeToNavigate && createPortal(
        <div aria-hidden="true">
          <div ref={backPreview} className="navigation-swipe-preview" data-direction="back"><ArrowLeft size={22} /></div>
          <div ref={forwardPreview} className="navigation-swipe-preview" data-direction="forward"><ArrowRight size={22} /></div>
        </div>,
        document.body,
      )}
    </div>
  );
}

const RootLayout = () => {
  return <NormalRootLayout />;
};
function SectionShortcuts() {
  useSectionNavigationShortcuts();
  return null;
}

function ModuleReviewAction() {
  const pathname = useRouterState({ select: state => (state.matches[state.matches.length - 1] ?? state.location).pathname });
  const worksheetOpen = useAnyWorksheetOpen() !== null;
  if (pathname === "/cards" || pathname === "/statistics" || pathname === "/review") return null;
  return !worksheetOpen && <ModuleReviewButton />;
}

const NormalRootLayout = () => {
  useLocalBackup(notifyOfBackupEdits);
  const isFullscreen = useIsFullscreen();
  const showTrafficLights = isTauri() && IS_MAC && !isFullscreen;
  const returnTo = useRouterState({ select: state => state.location.state.returnTo });
  // Keep the visible page's geometry until the next route resolves.
  const { pathname: visiblePath, search } = useRouterState({ select: state => state.matches[state.matches.length - 1] ?? state.location });
  const sessionPage = visiblePath === "/review" && inReviewSession(search as ReviewSearch);
  const reviewSubview = sessionPage || visiblePath === "/cards" || visiblePath === "/statistics";
  const reviewFromNote = useRouterState({ select: state => state.location.state.reviewFromNote }) && sessionPage;
  const matchedNote = useRouterState({ select: state => state.matches[state.matches.length - 1]?.routeId === "/$moduleId/" });
  const isPdfReader = /^\/files\/[^/]+/.test(visiblePath);
  const ownScroll = !["/", "/review", "/settings", "/statistics", "/todo"].includes(visiblePath);
  const backToReview = useBackToReview();
  const openStatistics = useOpenStatistics();
  useStatisticsShortcut(openStatistics);
  const compactPdfHeader = IS_IPAD && isPdfReader;
  const dockedPanel = useDockedPanelWidth();
  const sidebarOpen = useSelector(appStore, (state) => state.sidebarOpen);
  const navigate = useNavigate();
  const router = useRouter();
  useSavedRecordingToasts(navigate);
  const sectionScope = useModuleSectionScope();
  const navigateSection = useModuleSectionNavigation();
  useCommand({ ...action("navigation.review"), icon: Layers, keywords: ["flashcards"],
    run: () => navigateSection("review", sectionScope),
  });
  useEffect(() => {
    if (!isTauri()) return;
    return registerCommand({ id: "review.studyMore", title: studyMoreLabel, icon: Play, keywords: ["custom study", "practice", "cram"],
      run: () => requestStudyMore(sectionScope),
    });
  }, [sectionScope]);
  useEffect(() => {
    const reviewSection = (event: Event) => {
      const search = (event as CustomEvent<ReviewSearch>).detail;
      void navigate({ to: "/review", search, state: { reviewFromNote: true } });
    };
    window.addEventListener(REVIEW_SECTION_EVENT, reviewSection);
    return () => window.removeEventListener(REVIEW_SECTION_EVENT, reviewSection);
  }, [navigate]);
  useCommand({ ...action("navigation.cards"), icon: PanelsTopLeft, keywords: ["browse", "flashcards", "anki"],
    run: () => navigateSection("cards", sectionScope),
  });
  useCommand({ ...action("navigation.statistics"), icon: ChartColumn, keywords: ["stats", "retention", "reviews", "activity"],
    run: openStatistics,
  });
  useCommand({
    ...action("settings.open"), icon: Settings,
    run: () => requestApp(OPEN_SETTINGS_EVENT),
  });

  // Dispatched by the app menu.
  useEffect(() => {
    const openSettings = () => void navigate({ to: "/settings" });
    window.addEventListener(OPEN_SETTINGS_EVENT, openSettings);
    const unlisten = listen("open-main-settings", openSettings);
    return () => {
      window.removeEventListener(OPEN_SETTINGS_EVENT, openSettings);
      void unlisten.then(stop => stop()).catch(console.error);
    };
  }, [navigate]);

  useEffect(() => {
    // Settings can open from the native menu without hovering its sidebar link.
    void router.preloadRoute({ to: "/settings" });
  }, [router]);

  // Due counts and review include notes not opened since cards existed.
  useEffect(() => {
    void bootstrapNotes();
  }, []);

  useEffect(() => {
    if (!isSecondaryWindow()) void startSync();
  }, []);

  // Another device deleted the note shown here.
  useEffect(() => {
    const leave = (event: Event) => {
      const moduleId = (event as CustomEvent<string>).detail;
      const showing = isShowingModule(router.state.matches, moduleId);
      if (showing) void router.navigate({ to: "/", replace: true });
    };
    window.addEventListener(MODULE_DELETED_REMOTELY_EVENT, leave);
    return () => window.removeEventListener(MODULE_DELETED_REMOTELY_EVENT, leave);
  }, [router]);

  const reserveToolbarWidth = useCallback((element: HTMLDivElement | null) => {
    const wrapper = element?.closest<HTMLElement>('[data-slot="sidebar-wrapper"]');
    if (!element || !wrapper) return;

    const update = () => {
      wrapper.style.setProperty("--app-toolbar-controls-width", `${element.getBoundingClientRect().width}px`);
    };
    update();

    const observer = new ResizeObserver(update);
    observer.observe(element, { box: "border-box" });
    return () => {
      observer.disconnect();
      wrapper.style.removeProperty("--app-toolbar-controls-width");
    };
  }, []);

  return (
    <>
      <ActiveEditorProvider><MentionProvider>
        <SidebarProvider usesNativeMenuShortcuts={usesNativeMenuShortcuts}
          open={sidebarOpen}
          onOpenChange={setSidebarOpen}
          // Fills the body, which keeps clear of the iPad's status bar.
          className="relative h-full min-h-0 overflow-hidden overscroll-none"
          // Avoid resizing and recentering PDF canvases on every animation frame.
          style={{
            "--app-traffic-lights-width": showTrafficLights ? "calc(var(--spacing) * 18)" : "0px",
            ...(isPdfReader ? { "--sidebar-motion-duration": "0ms" } : {}),
          } as CSSProperties}
        >
          <SectionShortcuts />
          <AppSidebar />
          <CreateModule />
          {isTauri() && <><ExportCards /><ModuleStudySettings /><StudyMore /></>}
          <AddPdf />

          <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
            {/* Tauri's deep region includes noninteractive breadcrumb wrappers,
                while links, buttons, inputs and menu items block dragging. */}
            <header data-tauri-drag-region="deep" className={`app-header relative z-40 flex shrink-0 items-center bg-background ${compactPdfHeader ? "h-11" : "min-h-8 flex-wrap"}`}
              style={dockedPanel ? { paddingRight: dockedPanel, "--docked-panel-width": `${dockedPanel}px` } as CSSProperties : undefined}>
              <div className={`app-header-path flex items-center ${compactPdfHeader ? "min-w-0" : "h-8 flex-1"}`}>
                <FileBreadcrumb />
              </div>
              <div className={`ml-auto flex items-center gap-2 pr-3 ${compactPdfHeader ? "min-w-0" : "min-h-8 max-w-full shrink-0 overflow-x-auto [scrollbar-width:none]"}`}>
                <div id="page-actions-slot" className="contents" />
                <div id={WORKSHEET_ACTIONS_SLOT} className="contents" />
                <PdfHeaderActions />
                <div id={QUESTION_BANK_ACTIONS_SLOT} className="contents" />
                <ModuleReviewAction />
                {import.meta.env.DEV && matchedNote && IS_MAC && isTauri() && <ReadAloud />}
                <LectureButton notePage={matchedNote} />
                {isTauri() && IS_MAC && !sessionPage && <UndoRedo />}
                {!dockedPanel && <SidePanelButton />}
              </div>
              {/* Over a docked panel: its tabs and the button that hides it, so the panel reaches the top. */}
              {/* In the header's top row, beside the path, however many rows the header wraps to. */}
              {!!dockedPanel && <div data-tauri-drag-region="deep" className="absolute inset-y-0 right-0 flex items-start border-l-4 border-border pr-3" style={{ width: dockedPanel }}>
                <div ref={setSidePanelHeaderSlot} data-tauri-drag-region="deep" className="flex h-8 min-w-0 flex-1 items-center" />
                <div className="flex h-8 shrink-0 items-center"><SidePanelButton /></div>
              </div>}
            </header>

            <UpdateNotice />
            <div className="relative h-0 shrink-0"><FindBar /></div>

            {/* The panel sits under the header, so the header stays put when its tabs change. */}
            <div className="flex min-h-0 flex-1">
              <main className={ownScroll ? "min-h-0 min-w-0 flex-1 overflow-hidden" : "app-scroll-container min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8"}>
                <Outlet />
              </main>
              <AgentDock />
            </div>
          </SidebarInset>
          <div data-tauri-drag-region="deep" className="absolute left-0 top-0 z-50 flex h-8 items-center">
            {/* Traffic lights cover this corner only in the Mac app window. */}
            {showTrafficLights && <div className="h-full w-(--app-traffic-lights-width)" />}
            <div ref={reserveToolbarWidth} className="flex items-center pl-2 gap-1.5">
              <IconTooltip label="Toggle sidebar" hint={formatKeys(action("sidebar.toggle").keys)} side="bottom">
                <SidebarTrigger aria-label="Toggle sidebar" />
              </IconTooltip>
              {isTauri() && IS_MAC ? <NavigationButtons backToReview={reviewSubview && !reviewFromNote ? backToReview : undefined} /> : reviewSubview
                ? <ToolButton label={reviewFromNote ? backAction.title : "Back to Review"} side="bottom"
                    onClick={reviewFromNote ? () => router.history.back() : backToReview}><ArrowLeft /></ToolButton>
                : returnTo === "cards" &&
                <ToolButton label="Back to Cards" side="bottom" onClick={() => router.history.back()}><ArrowLeft /></ToolButton>}
              <div id="history-actions">{(!(isTauri() && IS_MAC) || sessionPage) && <UndoRedo />}</div>
            </div>
          </div>
          <CommandPalette cardScope={sectionScope} />
          <TodoCapture />
          <BackupEditsDialog />
          {onboardingAvailable && <Onboarding />}
        </SidebarProvider>
      </MentionProvider></ActiveEditorProvider>

      <SaveStatus />
      <CloseWhileRecording />

    </>
  );
};

export const Route = createRootRoute({ component: RootLayout });
