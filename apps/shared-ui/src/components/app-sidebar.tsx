import { shownNumber } from "@/lib/heading-numbering";
import { useBankGate } from "@/lib/question-bank";
import { SectionTooltip, useModuleSectionNavigation, useModuleSectionScope } from "./module-section-menu";
import { MiddleTruncate } from "./middle-truncate";
import { action, formatKeys } from "@/lib/shortcuts";
import { prepareNoteContent } from "@/lib/content";
import { useModules } from "@/lib/modules";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { TOGGLE_SIDEBAR_EVENT } from "@/lib/app-events";
import { Link, useMatchRoute, useRouter } from "@tanstack/react-router";
import { SidebarModules } from "./sidebar-modules";
import { ArrowUpRight, ChevronRight, Ellipsis, Upload, Files, FileQuestionMark, Layers, ListTodo, Pencil, Plus, Settings, SlidersHorizontal, Trash2 } from "lucide-react";
import { openSidebarSection, SidebarSectionNavigation, useSidebarSections } from "@/lib/sidebar-sections";
import type { Module } from "@/lib/types";
import { useSelector } from "@tanstack/react-store";
import { appStore, moduleNavigationPreference } from "@/lib/store";
import { useActiveEditor } from "@/lib/active-editor-context";
import { reorderSidebarSection } from "@/lib/section-reorder";
import { SidebarSectionRow } from "./sidebar-section-row";
import { addFilesLabel, pickPdfs } from "./add-pdf";
import { openDesktopWindow } from "@/lib/desktop-windows";
import { isOnboardingSandbox, isSecondaryWindow, isTauri } from "@/lib/backend";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import RenameModule from "./rename-module";
import DeleteModule from "./delete-module";
import UpdateStatus from "./update-status";
import { SyncNowButton } from "./sync-now-button";
import { BetaBadge } from "./beta-notice";
import { SidebarHelp, ShortcutsDialog, useReleaseNotice } from "./sidebar-help";
import { FeedbackDialog } from "./feedback-dialog";
import { MessagesDialog } from "./feedback-messages";
import { feedbackMessages, watchForAnswers } from "@/lib/feedback-messages";
import { useAppVersion } from "@/lib/app-version";
import { buttonVariants } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
import { memo, useCallback, useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import { useDueCounts } from "@/lib/card-sync";
import { requestStudySettings, studySettingsLabel } from "./settings/module-study-settings";
import { useTodoCount } from "@/lib/todos";
import { CardCounts } from "@/components/card-counts";

const ModuleMenu = ({ name, moduleId, children }: { name: string; moduleId: string; children: ReactNode }) => {
  const router = useRouter();
  const sidebarSections = useSelector(appStore, state => moduleNavigationPreference(state, moduleId, "sidebarSections"));
  const [menuOpen, setMenuOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const showMenu = () => { trigger.current?.focus(); setMenuOpen(true); };
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Shared by the pointer-positioned context menu and the "…" dropdown.
  const items = (Item: typeof DropdownMenuItem | typeof ContextMenuItem, Separator: typeof DropdownMenuSeparator | typeof ContextMenuSeparator) => (
    <>
      {isTauri() && <Item onClick={() => void openDesktopWindow(moduleId)}><ArrowUpRight />Open in new window</Item>}
      {isTauri() && <Separator />}
      {sidebarSections && <Item onClick={() => {
        openSidebarSection(moduleId, { kind: "add" }, router);
      }}><Plus />Add section</Item>}
      {isTauri() && <Item onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Item>}
      {(sidebarSections || isTauri()) && <Separator />}
      {isTauri() && <Item onClick={() => requestStudySettings(moduleId)}><SlidersHorizontal />{studySettingsLabel}</Item>}
      <Item onClick={() => setRenameOpen(true)}>
        <Pencil />
        Rename
      </Item>
      <Separator />
      <Item variant="destructive" onClick={() => setDeleteOpen(true)}>
        <Trash2 />
        Delete
      </Item>
    </>
  );

  return (
    <>
    <ContextMenu>
      <ContextMenuTrigger
        render={<SidebarMenuItem
          onKeyDown={event => {
            // The keyboard has no pointer position, so open the "…" menu instead.
            if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
              event.preventDefault(); showMenu();
            }
          }}
        />}
      >
        {children}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            render={
              <SidebarMenuAction ref={trigger} aria-label={`Actions for ${name || "Untitled module"}`}
                className="pointer-fine:opacity-0 peer-hover/module-row:opacity-100 peer-focus-visible/module-row:opacity-100 peer-has-[:focus-visible]/module-row:opacity-100 hover:opacity-100 focus-visible:opacity-100 aria-expanded:opacity-100 any-pointer-coarse:opacity-100" />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>

          <DropdownMenuContent>
            <DropdownMenuGroup>{items(DropdownMenuItem, DropdownMenuSeparator)}</DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuGroup>{items(ContextMenuItem, ContextMenuSeparator)}</ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
    <RenameModule
      moduleName={name}
      moduleId={moduleId}
      open={renameOpen}
      onOpenChange={setRenameOpen}
    />
    <DeleteModule
      moduleName={name || "Untitled module"}
      moduleId={moduleId}
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
    />
    </>
  );
};

// Wait for deliberate mouse intent so moving across the list does not
// decode every note. A quick press bypasses the delay, including on touch.
function useNotePreparation(moduleId: string, isActive: boolean) {
  const timer = useRef<number | undefined>(undefined);
  const cancel = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  useEffect(() => cancel, [cancel, moduleId, isActive]);
  return {
    onPointerEnter(event: React.PointerEvent) {
      if (isActive || event.pointerType !== "mouse" || event.buttons || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      cancel();
      timer.current = window.setTimeout(() => { void prepareNoteContent(moduleId); }, 65);
    },
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onPointerDown(event: React.PointerEvent) {
      cancel();
      if (isActive || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      void prepareNoteContent(moduleId);
    },
  };
}

const openedHeadingsKey = (moduleId: string) => `sidebar-opened-headings:${moduleId}`;
function openedHeadings(moduleId: string): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(openedHeadingsKey(moduleId)) ?? "[]");
    return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : []);
  } catch { return new Set(); }
}
function rememberOpenedHeadings(moduleId: string, opened: ReadonlySet<string>) {
  try {
    if (opened.size) localStorage.setItem(openedHeadingsKey(moduleId), JSON.stringify([...opened]));
    else localStorage.removeItem(openedHeadingsKey(moduleId));
  } catch { /* Storage may be unavailable; the folds just reset. */ }
}

function ModuleEntry({ module, isActive }: { module: Module; isActive: boolean }) {
  const prepare = useNotePreparation(module.id, isActive);
  const [expanded, setExpanded] = useState(isActive);
  const { sections, focusedKey, canReorder, loading, error, depth } = useSidebarSections(module.id, expanded);
  const router = useRouter();
  const sectionsId = `sidebar-sections-${module.id}`;
  // Heading rows start folded; the ones opened are remembered across launches. A folded row hides the deeper rows under it.
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => openedHeadings(module.id));
  const folded = (key: string) => !opened.has(key);
  const rows = useMemo(() => {
    let hideBelow = Infinity;
    return sections.flatMap((section, index) => {
      if (section.level > hideBelow) return [];
      hideBelow = Infinity;
      const foldable = (sections[index + 1]?.level ?? 0) > section.level;
      if (foldable && !opened.has(section.key)) hideBelow = section.level;
      return [{ section, foldable }];
    });
  }, [sections, opened]);
  const toggleFold = (key: string) => setOpened(current => {
    const next = new Set(current);
    if (!next.delete(key)) next.add(key);
    rememberOpenedHeadings(module.id, next);
    return next;
  });

  return <ModuleMenu moduleId={module.id} name={module.name}>
    {/* Two halves like the module menu in the breadcrumb, mirrored: the row lightens
        on hover and the half under the pointer takes the full highlight. */}
    <div className="peer/module-row group/module-row relative flex rounded-md hover:bg-sidebar-accent/50 has-data-active:bg-sidebar-accent">
    <button type="button" aria-label={`${expanded ? "Collapse" : "Expand"} sections of ${module.name || "Untitled module"}`}
      aria-expanded={expanded} aria-controls={expanded ? sectionsId : undefined}
      className="flex h-8 w-6 shrink-0 items-center justify-center rounded-l-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground group-has-data-active/module-row:hover:bg-sidebar-foreground/10 focus-visible:outline-2 focus-visible:outline-ring"
      onPointerDown={event => event.stopPropagation()}
      onClick={() => setExpanded(value => !value)}>
      <ChevronRight className={`size-3.5 ${expanded ? "rotate-90" : ""}`} />
    </button>
    <SidebarMenuButton {...prepare} className="min-w-0 flex-1 rounded-l-none pl-1 pr-8" isActive={isActive && (!expanded || !focusedKey)}
      render={<Link to="/$moduleId" params={{ moduleId: module.id }} />}
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openSidebarSection(module.id, { kind: "document" }, router);
      }}>
      <MiddleTruncate text={module.name || "Untitled module"} />
    </SidebarMenuButton>
    </div>
    {expanded && <ul id={sectionsId} aria-label={`Sections of ${module.name || "Untitled module"}`} className="mt-0.5 space-y-0.5 pl-5"
      onPointerDown={event => event.stopPropagation()}>
      {loading && <li className="px-2 py-1 text-xs text-muted-foreground" role="status">Loading sections…</li>}
      {error && <li className="px-2 py-1 text-xs text-muted-foreground" role="alert">Could not load sections.</li>}
      {!loading && !error && !sections.length && <li className="px-2 py-1 text-xs text-muted-foreground">{depth === 1 ? "No level 1 headings" : "No headings to show"}</li>}
      {rows.map(({ section, foldable }) => <SidebarSectionRow key={section.key}
          folded={foldable ? folded(section.key) : undefined} onToggleFold={() => toggleFold(section.key)}
          moduleId={module.id} headingId={section.key}
          title={section.title} level={section.level}
          number={shownNumber(section, module.heading_numbering)}
          selected={isActive && focusedKey === section.key} canReorder={canReorder && section.level === 1}
          onClick={() => openSidebarSection(module.id, section.target, router)}
        />)}
    </ul>}
  </ModuleMenu>;
}

// Only the old and new active rows change when switching notes.
const PlainModule = memo(function PlainModule({ moduleId, name, isActive }: { moduleId: string; name: string; isActive: boolean }) {
  const prepare = useNotePreparation(moduleId, isActive);
  return <ModuleMenu moduleId={moduleId} name={name}>
    <SidebarMenuButton {...prepare} className="peer/module-row" isActive={isActive} render={<Link to="/$moduleId" params={{ moduleId }} />}>
      <MiddleTruncate text={name || "Untitled module"} />
    </SidebarMenuButton>
  </ModuleMenu>;
});

const AppSidebar = () => {
  const { isPending, error, data } = useModules();
  const matchRoute = useMatchRoute();
  const { total } = useDueCounts();
  const todoCount = useTodoCount(useSelector(appStore, state => state.todoDeadlines));
  const { activeEditor } = useActiveEditor();
  const moduleNavigation = useSelector(appStore, state => state.moduleNavigation);
  const sidebarSectionsDefault = useSelector(appStore, state => state.sidebarSections);
  const bankEnabled = useBankGate();
  const moduleId = useModuleSectionScope();
  const navigateSection = useModuleSectionNavigation();
  const sections = [
    { id: "review" as const, label: "Review", icon: Layers, active: !!(matchRoute({ to: "/review" }) || matchRoute({ to: "/cards" }) || matchRoute({ to: "/statistics" })) },
    ...(bankEnabled ? [{ id: "questions" as const, label: "Questions", icon: FileQuestionMark, active: !moduleId && !!matchRoute({ to: "/questions" }) }] : []),
    { id: "files" as const, label: "Files", icon: Files, active: !moduleId && !!matchRoute({ to: "/files", fuzzy: true }) },
    { id: "todo" as const, label: "Todo", icon: ListTodo, active: !moduleId && !!matchRoute({ to: "/todo" }) },
  ];

  const router = useRouter();
  const { toggleSidebar, openMobile, setOpenMobile } = useSidebar();
  const closeSheet = useCallback(() => setOpenMobile(false), [setOpenMobile]);
  useEffect(() => {
    if (!openMobile) return;
    // Wait for navigation to commit so a blocked save leaves the sheet usable.
    return router.subscribe("onResolved", closeSheet);
  }, [openMobile, router, closeSheet]);
  const version = useAppVersion();
  const { hasUpdate, acknowledge } = useReleaseNotice(version);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const hasAnswer = useSelector(feedbackMessages, state => state.unread);
  const feedbackAccount = useSelector(feedbackMessages, state => state.account);
  useEffect(() => isTauri() && !isOnboardingSandbox() ? watchForAnswers() : undefined, []);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    window.addEventListener(TOGGLE_SIDEBAR_EVENT, toggleSidebar);
    return () => window.removeEventListener(TOGGLE_SIDEBAR_EVENT, toggleSidebar);
  }, [toggleSidebar]);

  return (
    <>
    {/* A section can open within the current route, or finish loading after the sheet closes. */}
    <SidebarSectionNavigation onNavigate={closeSheet} />
    <Sidebar>
      <div data-tauri-drag-region="deep" className="h-8 shrink-0" />
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu className="gap-0.5">
            {sections.map(section => <SidebarMenuItem key={section.id}>
              <SectionTooltip section={section.id} allModules><SidebarMenuButton isActive={section.active} onClick={() => void navigateSection(section.id, undefined, { sharedQuestions: true })}>
                <section.icon /><span>{section.label}</span>
                {section.id === "review" && <CardCounts className="ml-auto" counts={total} />}
                {section.id === "todo" && todoCount > 0 && <span className="ml-auto tabular-nums text-muted-foreground" aria-label={`${todoCount} due`}>{todoCount}</span>}
              </SidebarMenuButton></SectionTooltip>
            </SidebarMenuItem>)}
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Modules</SidebarGroupLabel>

          {isPending && <p role="status" className="px-2 py-1 text-sm text-muted-foreground">Loading modules…</p>}
          {error && <p role="alert" className="wrap-anywhere px-2 py-1 text-sm text-destructive">{error.message}</p>}

          {data && (
            <SidebarGroupContent>
              <SidebarModules modules={data} onReorderSection={move => reorderSidebarSection(move, activeEditor)} renderModule={(module, preview) => {
                  const isActive = moduleId === module.id;
                  const showSections = moduleNavigation[module.id]?.sidebarSections ?? sidebarSectionsDefault;
                  return showSections && !preview
                    ? <ModuleEntry key={module.id} module={module} isActive={isActive} />
                    : <PlainModule key={module.id} moduleId={module.id} name={module.name} isActive={isActive} />;
                }} />
            </SidebarGroupContent>
          )}
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="flex-row items-center">
        {isTauri() && <SidebarHelp triggerRef={helpTrigger} version={version} hasUpdate={hasUpdate}
          hasAnswer={hasAnswer}
          onMenuOpen={acknowledge} onShowShortcuts={() => setShortcutsOpen(true)}
          onContact={() => setContactOpen(true)} onMessages={() => setMessagesOpen(true)} />}
        <div className="ml-auto">
          <UpdateStatus>
            <BetaBadge />
            {/* Sync runs only in the main window; another window would start a second engine. */}
            {isTauri() && !isSecondaryWindow() && <SyncNowButton />}
            <IconTooltip label="Settings" hint={formatKeys(action("settings.open").keys)} side="top">
              <Link to="/settings" aria-label="Settings" className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "text-muted-foreground aria-[current=page]:text-foreground" })}><Settings /></Link>
            </IconTooltip>
          </UpdateStatus>
        </div>
      </SidebarFooter>
    </Sidebar>
    {isTauri() && <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} helpTrigger={helpTrigger} />}
    {isTauri() && <FeedbackDialog open={contactOpen} onClose={() => setContactOpen(false)} version={version} helpTrigger={helpTrigger} />}
    {isTauri() && <MessagesDialog key={feedbackAccount} open={messagesOpen} onClose={() => setMessagesOpen(false)} helpTrigger={helpTrigger} />}
    </>
  );
};

export default AppSidebar;
