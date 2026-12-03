import { useEffect, useState, type RefObject } from "react";
import { Download, Keyboard, List, Mail, Sparkles } from "lucide-react";
import { feedbackEmail } from "@/components/beta-notice";
import { IconTooltip } from "@/components/icon-tooltip";
import { ShortcutList } from "@/components/shortcut-list";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { capabilities, openExternalLink } from "@/lib/backend";
import { acceptsAppShortcut } from "@/lib/shortcuts";

const changelog = "https://memnoter.com/changelog";
const firstVersionKey = "memnoter:first-launched-version";

export function useReleaseNotice(version: string | undefined) {
  const [hasSavedView] = useState(() => {
    try {
      // Older installations already saved their view state.
      return capabilities.updates && localStorage.getItem("app-state") !== null;
    } catch {
      return false;
    }
  });
  const [unseenVersion, setUnseenVersion] = useState<string>();
  const [menuOpened, setMenuOpened] = useState(false);

  useEffect(() => {
    if (!capabilities.updates || !version) return;
    try {
      const firstVersion = localStorage.getItem(firstVersionKey);
      if (firstVersion === null && !hasSavedView) {
        localStorage.setItem(firstVersionKey, version);
        return;
      }
      if (firstVersion === version) return;

      const seenKey = `memnoter:release-notes-seen:${version}`;
      if (menuOpened) localStorage.setItem(seenKey, "1");
      else if (localStorage.getItem(seenKey) === null) setUnseenVersion(version);
    } catch {
      // Keep the indicator quiet if it cannot be remembered.
    }
  }, [version, hasSavedView, menuOpened]);

  return { hasUpdate: !!version && unseenVersion === version && !menuOpened, acknowledge: () => setMenuOpened(true) };
}

export function SidebarHelp({ triggerRef, version, hasUpdate, onMenuOpen, onShowShortcuts }: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  version: string | undefined;
  hasUpdate: boolean;
  onMenuOpen: () => void;
  onShowShortcuts: () => void;
}) {
  return (
    <DropdownMenu onOpenChange={open => { if (open) onMenuOpen(); }}>
      <IconTooltip label="Help" side="top">
        <DropdownMenuTrigger render={<Button ref={triggerRef} variant="ghost" size="icon-sm"
          className="relative text-muted-foreground" aria-label="Help"
          aria-description={hasUpdate ? "New release available in What's new" : undefined} />}>
          <span aria-hidden="true" className="text-base leading-none font-semibold">?</span>
          {hasUpdate && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-sidebar-primary" />}
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent side="top">
        <DropdownMenuItem onClick={onShowShortcuts} aria-keyshortcuts="?">
          <Keyboard className="size-3" /> Keyboard shortcuts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!version} onClick={() => version && openExternalLink(`${changelog}#v${version}`)}>
          <Sparkles className="size-3" /> What's new
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternalLink(changelog)}>
          <List className="size-3" /> Changelog
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openExternalLink(`mailto:${feedbackEmail}`)}>
          <Mail className="size-3" /> Send feedback
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternalLink("https://memnoter.com/#download")}>
          <Download className="size-3" /> Download apps
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ShortcutsDialog({ open, onOpenChange, helpTrigger }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  helpTrigger: RefObject<HTMLButtonElement | null>;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // Shift can be required to type this character, depending on the layout.
      if (event.key !== "?" || event.altKey || event.ctrlKey || event.metaKey || !acceptsAppShortcut(event)) return;
      event.preventDefault();
      onOpenChange(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        finalFocus={() => helpTrigger.current?.getClientRects().length ? helpTrigger.current : true}>
        <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
        <ShortcutList />
      </DialogContent>
    </Dialog>
  );
}
