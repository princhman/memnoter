import { useEffect, useRef, useState, type RefObject } from "react";
import { Bug, CircleQuestionMark, Compass, Download, Keyboard, Mail, MessageCircleQuestionMark, Sparkles } from "lucide-react";
import { feedbackEmail } from "@/components/beta-notice";
import { IconTooltip } from "@/components/icon-tooltip";
import { ShortcutList } from "@/components/shortcut-list";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { capabilities, openExternalLink } from "@/lib/backend";
import { IS_LINUX, IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { acceptsAppShortcut } from "@/lib/shortcuts";
import { onboardingAvailable, REPLAY_ONBOARDING } from "@/lib/onboarding";

const changelog = "https://memnoter.com/changelog";
const system = IS_MAC ? "macOS" : IS_WINDOWS ? "Windows" : IS_LINUX ? "Linux" : "Unknown";

function bugReport(version: string | undefined) {
  const subject = "Bug report";
  const body = `What happened:\n\n\nWhat I expected:\n\n\nSteps to reproduce:\n1. \n\n---\nMemnoter ${version ?? "unknown version"} on ${system}`;
  return `mailto:${feedbackEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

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
          <CircleQuestionMark aria-hidden="true" />
          {hasUpdate && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-sidebar-primary" />}
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent side="top">
        <DropdownMenuItem onClick={onShowShortcuts} aria-keyshortcuts="?">
          <Keyboard /> Keyboard shortcuts <Kbd className="ml-auto" aria-hidden="true">?</Kbd>
        </DropdownMenuItem>
        {onboardingAvailable && <DropdownMenuItem onClick={() => window.dispatchEvent(new Event(REPLAY_ONBOARDING))}>
          <Compass /> Take the tour
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={() => openExternalLink("https://memnoter.com/support")}>
          <MessageCircleQuestionMark /> Help and support
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternalLink(version ? `${changelog}#v${version}` : changelog)}>
          <Sparkles /> What's new
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openExternalLink(bugReport(version))}>
          <Bug /> Report a bug
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternalLink(`mailto:${feedbackEmail}`)}>
          <Mail /> Send feedback
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => openExternalLink("https://memnoter.com/#download")}>
          <Download /> Get Memnoter for iPhone and iPad
        </DropdownMenuItem>
        {version && <>
          <DropdownMenuSeparator />
          <p className="px-2 py-1 text-xs text-muted-foreground">Memnoter {version}</p>
        </>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ShortcutsDialog({ open, onOpenChange, helpTrigger }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  helpTrigger: RefObject<HTMLButtonElement | null>;
}) {
  const title = useRef<HTMLHeadingElement>(null);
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
      <DialogContent initialFocus={title} className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        finalFocus={() => helpTrigger.current?.getClientRects().length ? helpTrigger.current : true}>
        <DialogHeader><DialogTitle ref={title} tabIndex={-1} className="outline-none">Keyboard shortcuts</DialogTitle></DialogHeader>
        <ShortcutList />
      </DialogContent>
    </Dialog>
  );
}
