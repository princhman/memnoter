import { useBankGate } from "@/lib/question-bank";
import { SectionTooltip, useModuleSectionNavigation, useModuleSectionScope, type ModuleSection } from "./module-section-menu";
import { MiddleTruncate } from "./middle-truncate";
import { action, formatKeys } from "@/lib/shortcuts";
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
import { ArrowUpRight, ChevronRight, Ellipsis, Upload, FileText, House, Files, CircleHelp, Layers, Pencil, Plus, Settings, Trash2 } from "lucide-react";
import { openSidebarSection, SidebarSectionNavigation, useSidebarSections } from "@/lib/sidebar-sections";
import type { Module } from "@/lib/types";
import { useSelector } from "@tanstack/react-store";
import { appStore, moduleNavigationPreference } from "@/lib/store";
import { useActiveEditor } from "@/lib/active-editor-context";
import { reorderSidebarSection } from "@/lib/section-reorder";
import { SidebarSectionRow } from "./sidebar-section-row";
import { addFilesLabel, pickPdfs } from "./add-pdf";
import { openDesktopWindow } from "@/lib/desktop-windows";
import { isSecondaryWindow, isTauri } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import RenameModule from "./rename-module";
import DeleteModule from "./delete-module";
import UpdateStatus from "./update-status";
import { SyncNowButton } from "./sync-now-button";
import { BetaBadge } from "./beta-notice";
import { SidebarHelp, ShortcutsDialog, useReleaseNotice } from "./sidebar-help";
import { useAppVersion } from "@/lib/app-version";
import { Button } from "@/components/ui/button";
import { IconTooltip } from "@/components/icon-tooltip";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { useDueCounts } from "@/lib/card-sync";
import { syncDownloadLabel, syncStatusStore } from "@/lib/sync/manager";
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
  const items = (Item: typeof DropdownMenuItem | typeof ContextMenuItem) => (
    <>
      {isTauri() && <Item onClick={() => void openDesktopWindow(moduleId)}><ArrowUpRight />Open in new window</Item>}
      {sidebarSections && <Item onClick={() => {
        openSidebarSection(moduleId, { kind: "add" }, router);
      }}><Plus />Add section</Item>}
      {(isTauri() || hasWebShell()) && <Item onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Item>}
      <Item onClick={() => setRenameOpen(true)}>
        <Pencil />
        Rename
      </Item>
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
              <SidebarMenuAction ref={trigger} showOnHover aria-label={`Actions for ${name}`} />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>

          <DropdownMenuContent>
            <DropdownMenuGroup>{items(DropdownMenuItem)}</DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuGroup>{items(ContextMenuItem)}</ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
    <RenameModule
      moduleName={name}
      moduleId={moduleId}
      open={renameOpen}
      onOpenChange={setRenameOpen}
    />
    <DeleteModule
      moduleName={name}
      moduleId={moduleId}
      open={deleteOpen}
      onOpenChange={setDeleteOpen}
    />
    </>
  );
};

function ModuleEntry({ module, isActive }: { module: Module; isActive: boolean }) {
  const [expanded, setExpanded] = useState(isActive);
  const { sections, focusedKey, canReorder, loading, error } = useSidebarSections(module.id, expanded);
  const router = useRouter();
  const sectionsId = `sidebar-sections-${module.id}`;
  useEffect(() => { if (isActive) setExpanded(true); }, [isActive]);

  return <ModuleMenu moduleId={module.id} name={module.name}>
    <div className="relative">
    <button type="button" aria-label={`${expanded ? "Collapse" : "Expand"} sections of ${module.name}`}
      aria-expanded={expanded} aria-controls={expanded ? sectionsId : undefined}
      className="absolute top-1 left-0 z-10 flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-2 focus-visible:outline-ring"
      onPointerDown={event => event.stopPropagation()}
      onClick={() => setExpanded(value => !value)}>
      <ChevronRight className={`size-3.5 ${expanded ? "rotate-90" : ""}`} />
    </button>
    <SidebarMenuButton className="pl-7" isActive={isActive && !focusedKey}
      render={<Link to="/$moduleId" params={{ moduleId: module.id }} />}
      onClick={event => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        openSidebarSection(module.id, { kind: "document" }, router);
      }}>
      <MiddleTruncate text={module.name} />
    </SidebarMenuButton>
    </div>
    {expanded && <ul id={sectionsId} aria-label={`Sections of ${module.name}`} className="mt-0.5 space-y-0.5 pl-5"
      onPointerDown={event => event.stopPropagation()}>
      {loading && <li className="px-2 py-1 text-xs text-muted-foreground" role="status">Loading sections…</li>}
      {error && <li className="px-2 py-1 text-xs text-muted-foreground" role="alert">Could not load sections.</li>}
      {!loading && !error && !sections.length && <li className="px-2 py-1 text-xs text-muted-foreground">No H1 sections</li>}
      {sections.map(section => <SidebarSectionRow key={section.key}
          moduleId={module.id} headingId={section.key}
          title={section.title}
          number={module.heading_numbering ? section.number : undefined}
          selected={isActive && focusedKey === section.key} canReorder={canReorder}
          onClick={() => openSidebarSection(module.id, section.target, router)}
        />)}
    </ul>}
  </ModuleMenu>;
}

const AppSidebar = () => {
  const { isPending, error, data } = useModules();
  const matchRoute = useMatchRoute();
  const { total } = useDueCounts();
  const preparingCards = useSelector(syncStatusStore, state => state.preparingCards);
  const downloading = useSelector(syncStatusStore, state => state.initialDownload ? syncDownloadLabel(state) : null);
  const { activeEditor } = useActiveEditor();
  const moduleNavigation = useSelector(appStore, state => state.moduleNavigation);
  const sidebarSectionsDefault = useSelector(appStore, state => state.sidebarSections);
  const bankEnabled = useBankGate();
  const moduleId = useModuleSectionScope();
  const navigateSection = useModuleSectionNavigation();
  const sections: { id: ModuleSection; label: string; icon: typeof FileText; active: boolean }[] = [
    { id: "files", label: "Files", icon: Files, active: !moduleId && !!matchRoute({ to: "/files" }) },
    ...(bankEnabled ? [{ id: "questions" as const, label: "Questions", icon: CircleHelp, active: !moduleId && !!matchRoute({ to: "/questions" }) }] : []),
    { id: "review", label: "Review", icon: Layers, active: !moduleId && !!matchRoute({ to: "/review" }) },
  ];

  const { toggleSidebar } = useSidebar();
  const version = useAppVersion();
  const { hasUpdate, acknowledge } = useReleaseNotice(version);
  const showHelp = isTauri() || hasWebShell();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const helpTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    window.addEventListener(TOGGLE_SIDEBAR_EVENT, toggleSidebar);
    return () => window.removeEventListener(TOGGLE_SIDEBAR_EVENT, toggleSidebar);
  }, [toggleSidebar]);

  return (
    <>
    <Sidebar>
      <SidebarSectionNavigation />
      <div data-tauri-drag-region="deep" className="h-8 shrink-0" />
      <SidebarContent>
        <SidebarGroup>
          <SidebarMenu className="gap-0.5">
            <SidebarMenuItem>
              <SidebarMenuButton
                isActive={!!matchRoute({ to: "/" })}
                render={<Link to="/" />}
              >
                <House />
                <span>Home</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
            {sections.map(section => <SidebarMenuItem key={section.id}>
              <SectionTooltip section={section.id} allModules><SidebarMenuButton isActive={section.active} onClick={() => void navigateSection(section.id, undefined, { sharedQuestions: true })}>
                <section.icon /><span>{section.label}</span>
                {section.id === "review" && !preparingCards && <CardCounts className="ml-auto" counts={total} />}
              </SidebarMenuButton></SectionTooltip>
            </SidebarMenuItem>)}
          </SidebarMenu>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupLabel>Modules</SidebarGroupLabel>

          {isPending && <div>Loading...</div>}
          {error && <div>Error: {error.message}</div>}

          {data && (
            <SidebarGroupContent>
              {data.length === 0 && downloading && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{downloading}</p>}
              <SidebarModules modules={data} onReorderSection={move => reorderSidebarSection(move, activeEditor)} renderModule={(module, preview) => {
                  const isActive = moduleId === module.id;
                  const showSections = moduleNavigation[module.id]?.sidebarSections ?? sidebarSectionsDefault;
                  return showSections && !preview
                    ? <ModuleEntry key={module.id} module={module} isActive={isActive} />
                    : <ModuleMenu key={module.id} moduleId={module.id} name={module.name}>
                      <SidebarMenuButton isActive={isActive} render={<Link to="/$moduleId" params={{ moduleId: module.id }} />}>
                        <MiddleTruncate text={module.name} />
                      </SidebarMenuButton>
                    </ModuleMenu>;
                }} />
            </SidebarGroupContent>
          )}
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="flex-row items-center">
        {showHelp && <SidebarHelp triggerRef={helpTrigger} version={version} hasUpdate={hasUpdate}
          onMenuOpen={acknowledge} onShowShortcuts={() => setShortcutsOpen(true)} />}
        <div className="ml-auto">
          <UpdateStatus>
            <BetaBadge />
            {/* Sync runs only in the main window; another window would start a second engine. */}
            {(hasWebShell() || (isTauri() && !isSecondaryWindow())) && <SyncNowButton />}
            <IconTooltip label="Settings" hint={formatKeys(action("settings.open").keys)} side="top">
              <Button variant="ghost" size="icon-sm" className="text-muted-foreground aria-[current=page]:text-foreground" aria-label="Settings" render={<Link to="/settings" />}><Settings /></Button>
            </IconTooltip>
          </UpdateStatus>
        </div>
      </SidebarFooter>
    </Sidebar>
    {showHelp && <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} helpTrigger={helpTrigger} />}
    </>
  );
};

export default AppSidebar;
