import { useEffect, useRef, useState, type RefObject } from "react";
import { CircleQuestionMark, Compass, Download, Inbox, Keyboard, Lightbulb, Mail, MessageCircleQuestionMark, Sparkles } from "lucide-react";
import { IconTooltip } from "@/components/icon-tooltip";
import { ShortcutList } from "@/components/shortcut-list";
import { Kbd } from "@/components/ui/kbd";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { capabilities, openExternalLink } from "@/lib/backend";
import { acceptsAppShortcut } from "@/lib/shortcuts";
import { canTakeOnboardingTour, onboardingTourLabel, takeOnboardingTour } from "@/lib/onboarding";

const changelog = "https://memnoter.com/changelog";
const contactHint = "Whether it's a bug, a feature request or a question, we would love to know.";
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

export function SidebarHelp({ triggerRef, version, hasUpdate, hasMessages, hasAnswer, onMenuOpen, onShowShortcuts, onContact, onMessages }: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  version: string | undefined;
  hasUpdate: boolean;
  /** A message was sent from here. */
  hasMessages: boolean;
  /** One has an answer that was not opened. */
  hasAnswer: boolean;
  onMenuOpen: () => void;
  onShowShortcuts: () => void;
  onContact: () => void;
  onMessages: () => void;
}) {
  return (
    <DropdownMenu onOpenChange={open => { if (open) onMenuOpen(); }}>
      <IconTooltip label="Help" side="top">
        <DropdownMenuTrigger render={<Button ref={triggerRef} variant="ghost" size="icon-sm"
          className="relative text-muted-foreground" aria-label="Help"
          aria-description={hasAnswer ? "New answer in Your messages" : hasUpdate ? "New release available in What's new" : undefined} />}>
          <CircleQuestionMark aria-hidden="true" />
          {(hasUpdate || hasAnswer) && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-sidebar-primary" />}
        </DropdownMenuTrigger>
      </IconTooltip>
      <DropdownMenuContent side="top">
        <DropdownMenuItem onClick={onShowShortcuts} aria-keyshortcuts="?">
          <Keyboard /> Keyboard shortcuts <Kbd className="ml-auto" aria-hidden="true">?</Kbd>
        </DropdownMenuItem>
        {canTakeOnboardingTour && <DropdownMenuItem onClick={takeOnboardingTour}>
          <Compass /> {onboardingTourLabel}
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={() => openExternalLink("https://memnoter.com/support")}>
          <MessageCircleQuestionMark /> Help and support
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => openExternalLink(version ? `${changelog}#v${version}` : changelog)}>
          <Sparkles /> What's new
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* Beside the menu, so it covers none of the other items. */}
        <IconTooltip label={contactHint} side="right">
          <DropdownMenuItem onClick={onContact} aria-description={contactHint}>
            <Mail /> Contact us
          </DropdownMenuItem>
        </IconTooltip>
        {hasMessages && <DropdownMenuItem onClick={onMessages} aria-description={hasAnswer ? "New answer" : undefined}>
          <Inbox /> Your messages
          {hasAnswer && <span aria-hidden="true" className="ml-auto size-1.5 rounded-full bg-primary" />}
        </DropdownMenuItem>}
        <DropdownMenuItem onClick={() => openExternalLink("https://feedback.memnoter.com")}>
          <Lightbulb /> Feature requests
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
