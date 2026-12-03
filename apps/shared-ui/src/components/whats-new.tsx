import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useAppVersion } from "@/lib/app-version";
import { capabilities, openExternalLink } from "@/lib/backend";
import { Button } from "@/components/ui/button";

const headline: string | undefined = import.meta.env.VITE_RELEASE_HEADLINE;
const releaseTag: string | undefined = import.meta.env.VITE_RELEASE_TAG;
const release = releaseTag && headline ? { tag: releaseTag, headline } : null;
const firstVersionKey = "memnoter:first-launched-version";

function hasLaunchedBefore() {
  try {
    // The view state also identifies installations that predate release notices.
    return localStorage.getItem(firstVersionKey) !== null || localStorage.getItem("app-state") !== null;
  } catch {
    return false;
  }
}

export function useWhatsNew(sidebarVisible: boolean) {
  const version = useAppVersion(capabilities.updates && !!releaseTag);
  const [launchedBefore] = useState(hasLaunchedBefore);
  const [shownVersion, setShownVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!capabilities.updates || typeof version !== "string" || !version) return;
    try {
      const firstVersion = localStorage.getItem(firstVersionKey);
      if (!launchedBefore && firstVersion === null) localStorage.setItem(firstVersionKey, version);
      if (!launchedBefore || firstVersion === version || !sidebarVisible || release?.tag !== `v${version}`) return;

      const seenKey = `memnoter:release-notes-seen:${version}`;
      if (localStorage.getItem(seenKey)) return;
      localStorage.setItem(seenKey, "1");
      setShownVersion(version);
    } catch {
      // Keep the notice quiet if its presentation cannot be remembered.
    }
  }, [version, launchedBefore, sidebarVisible]);

  return { announcement: release && shownVersion ? { ...release, version: shownVersion } : null, dismiss: () => setShownVersion(null) };
}

export function WhatsNewCard({ announcement, dismiss }: {
  announcement: NonNullable<ReturnType<typeof useWhatsNew>["announcement"]>;
  dismiss: () => void;
}) {
  return (
    <div className="group/whats-new relative rounded-lg bg-sidebar-accent">
      <button
        type="button"
        onClick={() => {
          openExternalLink(`https://memnoter.com/changelog#v${announcement.version}`);
          dismiss();
        }}
        className="w-full rounded-lg px-3 py-2.5 pr-8 text-left hover:bg-foreground/5 focus-visible:outline-2 focus-visible:outline-sidebar-ring"
      >
        <span className="block text-xs text-muted-foreground">What's new</span>
        <span className="mt-1 line-clamp-2 text-sm leading-snug">{announcement.headline}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Dismiss what's new"
        onClick={dismiss}
        className="absolute right-1 top-1 text-muted-foreground pointer-fine:opacity-0 group-hover/whats-new:opacity-100 group-focus-within/whats-new:opacity-100"
      >
        <X />
      </Button>
    </div>
  );
}
