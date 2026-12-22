import { useModuleSectionNavigation, useModuleSectionScope } from "@/components/module-section-menu";
import { createPortal } from "react-dom";
import { MentionProvider } from "@/components/mentions";
import { UpdateNotice } from "@/components/update-notice";
import { isShowingModule } from "@/lib/open-module";
import { AddPdf } from "@/components/add-pdf";
import { QUESTION_BANK_ACTIONS_SLOT } from "@/components/question-bank";
import { FilesPanelButton, PdfHeaderActions } from "@/components/pdf-header-actions";
import { action, formatKeys } from "@/lib/shortcuts";
import { cardStudyTitle } from "@/lib/card-study-selection";
import { CardCounts } from "@/components/card-counts";
import { reviewActionsStore } from "@/lib/review-actions";
import { openReview } from "@/components/card-navigation-guard";
import { useExpireParkedReview } from "@/lib/review-resume";
import { useBackToReview, useOpenStatistics, useStatisticsShortcut } from "@/hooks/use-statistics";
import { BackupEditsDialog, notifyOfBackupEdits } from "@/components/settings/backup-edits-dialog";
import { useLocalBackup } from "@/lib/local-backup";
import { bootstrapNotes } from "@/lib/bootstrap";
import { createRootRoute, Outlet, useNavigate, useRouter, useRouterState, useSearch } from "@tanstack/react-router";
import { startSync } from "@/lib/sync/manager";
import { MODULE_DELETED_REMOTELY_EVENT } from "@/lib/sync/apply-remote";
import AppSidebar from "@/components/app-sidebar";
import { isSecondaryWindow, isTauri, listen } from "@/lib/backend";
import { StudyMore } from "@/components/study-more";
import { requestStudyMore, studyMoreLabel } from "@/lib/study-more";
import { Button } from "@/components/ui/button";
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
import { ActiveEditorProvider } from "@/lib/active-editor-context";
import { UndoRedo } from "@/components/undo-redo";
import { FindBar } from "@/components/find-bar";
import { CommandPalette } from "@/components/command-palette";
import { IconTooltip } from "@/components/icon-tooltip";
import { ToolButton } from "@/components/ui/tool-button";
import { ArrowLeft, ArrowRight, ChartColumn, Layers, PanelsTopLeft, Play, Settings } from "lucide-react";
import { useSelector } from "@tanstack/react-store";
import { appStore, setSidebarOpen } from "@/lib/store";
import SaveStatus from "@/components/save-status";
import { useCallback, useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { registerCommand, useCommand } from "@/lib/commands";
import { NAVIGATE_BACK_EVENT, NAVIGATE_FORWARD_EVENT, OPEN_SETTINGS_EVENT, requestApp, usesNativeMenuShortcuts } from "@/lib/app-events";

const backAction = action("navigation.back");
const forwardAction = action("navigation.forward");

function NavigationButtons() {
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
    if (getCanGoBack()) history.back();
  }, [history, getCanGoBack]);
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
      <ToolButton label={backAction.title} hint={formatKeys(backAction.keys)} side="bottom" disabled={!canGoBack} onClick={goBack}>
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

function ReviewActions() {
  const pathname = useRouterState({ select: state => state.location.pathname });
  const openStatistics = useOpenStatistics();
  const navigateSection = useModuleSectionNavigation();
  const review = useSelector(reviewActionsStore, state => state);
  // A worksheet owns the header actions; card review does not belong there.
  const worksheetOpen = useAnyWorksheetOpen() !== null;
  const { cardStudy, module } = useSearch({ strict: false });
  const navigate = useNavigate();
  const reviewPage = pathname === "/review";
  if (!reviewPage && pathname !== "/cards") return !worksheetOpen && <ModuleReviewButton />;

  return <>
    {reviewPage && (cardStudy
      ? cardStudyTitle(cardStudy) && !review?.studyFinished && <div className="flex shrink-0 items-center gap-1 whitespace-nowrap">
        {review?.selectionRemaining != null && <span className="text-xs tabular-nums text-muted-foreground">{review.selectionRemaining.toLocaleString()} left</span>}
        <Button size="xs" variant="ghost" onClick={() => void navigate({ to: "/review", search: { module }, replace: true, state: {} })}>Leave study</Button>
      </div>
      : review?.counts && <CardCounts className="shrink-0 text-sm" counts={review.counts} current={review.current} />)}
    <div className="flex shrink-0 items-center gap-1">
      {reviewPage && <ToolButton size="sm" label="Cards" hint={formatKeys(action("navigation.cards").keys)} side="bottom" onClick={() => void navigateSection("cards", module)}>
        <PanelsTopLeft />
        Cards
      </ToolButton>}
      <ToolButton label="Statistics" hint={formatKeys(action("navigation.statistics").keys)} side="bottom" onClick={() => void openStatistics()}>
        <ChartColumn />
      </ToolButton>
    </div>
  </>;
}

const NormalRootLayout = () => {
  useLocalBackup(notifyOfBackupEdits);
  const isFullscreen = useIsFullscreen();
  const showTrafficLights = isTauri() && IS_MAC && !isFullscreen;
  const returnTo = useRouterState({ select: state => state.location.state.returnTo });
  const pathname = useRouterState({ select: state => state.location.pathname });
  // Keep the visible page's geometry until the next route resolves.
  const visiblePath = useRouterState({ select: state => state.matches[state.matches.length - 1]?.pathname ?? state.location.pathname });
  useExpireParkedReview(pathname, returnTo);
  const reviewPage = visiblePath === "/review";
  const reviewSubview = pathname === "/cards" || pathname === "/statistics";
  const isPdfReader = /^\/files\/[^/]+/.test(visiblePath);
  const ownScroll = !["/", "/review", "/settings", "/statistics", "/todo"].includes(visiblePath);
  const backToReview = useBackToReview();
  const openStatistics = useOpenStatistics();
  useStatisticsShortcut(openStatistics);
  const compactPdfHeader = IS_IPAD && isPdfReader;
  const sidebarOpen = useSelector(appStore, (state) => state.sidebarOpen);
  const navigate = useNavigate();
  const router = useRouter();
  useCommand({ id: "review.all", icon: Layers, title: "Review all cards", keywords: ["flashcards"],
    run: () => openReview(() => navigate({ to: "/review", search: {} })),
  });
  const sectionScope = useModuleSectionScope();
  const navigateSection = useModuleSectionNavigation();
  useEffect(() => {
    if (!isTauri()) return;
    return registerCommand({ id: "review.studyMore", title: studyMoreLabel, icon: Play, keywords: ["custom study", "practice", "cram"],
      run: () => requestStudyMore(sectionScope),
    });
  }, [sectionScope]);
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
            <header data-tauri-drag-region="deep" className={`app-header relative z-40 flex shrink-0 items-center bg-background ${reviewPage ? "@container/app-header" : ""} ${compactPdfHeader ? "h-11" : "min-h-8 flex-wrap"}`}>
              <div className={`app-header-path flex items-center ${compactPdfHeader ? "min-w-0" : "h-8 flex-1"}`}>
                <FileBreadcrumb />
              </div>
              <div className={`ml-auto flex items-center gap-2 pr-3 ${reviewPage ? "@min-[43rem]/app-header:gap-3" : ""} ${compactPdfHeader ? "min-w-0" : "min-h-8 max-w-full shrink-0 overflow-x-auto [scrollbar-width:none]"}`}>
                <div id="page-actions-slot" className="contents" />
                <div id={WORKSHEET_ACTIONS_SLOT} className="contents" />
                <PdfHeaderActions />
                <div id={QUESTION_BANK_ACTIONS_SLOT} className="contents" />
                <ReviewActions />
                {isTauri() && IS_MAC && <UndoRedo />}
                <FilesPanelButton />
              </div>
            </header>

            <UpdateNotice />
            <div className="relative h-0 shrink-0"><FindBar /></div>

            <main className={ownScroll ? "min-h-0 flex-1 overflow-hidden" : "app-scroll-container min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 pt-8"}>
              <Outlet />
            </main>
          </SidebarInset>
          <div data-tauri-drag-region="deep" className="absolute left-0 top-0 z-50 flex h-8 items-center">
            {/* Traffic lights cover this corner only in the Mac app window. */}
            {showTrafficLights && <div className="h-full w-(--app-traffic-lights-width)" />}
            <div ref={reserveToolbarWidth} className="flex items-center pl-2 gap-1.5">
              <IconTooltip label="Toggle sidebar" hint={formatKeys(action("sidebar.toggle").keys)} side="bottom">
                <SidebarTrigger aria-label="Toggle sidebar" />
              </IconTooltip>
              {isTauri() && IS_MAC ? <NavigationButtons /> : reviewSubview
                ? <ToolButton label="Back to Review" side="bottom" onClick={backToReview}><ArrowLeft /></ToolButton>
                : returnTo === "cards" &&
                <ToolButton label="Back to Cards" side="bottom" onClick={() => router.history.back()}><ArrowLeft /></ToolButton>}
              <div id="history-actions">{!(isTauri() && IS_MAC) && <UndoRedo />}</div>
            </div>
          </div>
          <CommandPalette cardScope={sectionScope} />
          <TodoCapture />
          <BackupEditsDialog />
        </SidebarProvider>
      </MentionProvider></ActiveEditorProvider>

      <SaveStatus />

    </>
  );
};

export const Route = createRootRoute({ component: RootLayout });
