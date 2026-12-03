import { useEffect, useRef, useState } from "react";
import MarkdownIt from "markdown-it";
import { X } from "lucide-react";
import { useAppVersion } from "@/lib/app-version";
import { capabilities, openExternalLink } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const markdown = new MarkdownIt({ html: false });
const bundledNotes: string | undefined = import.meta.env.VITE_RELEASE_NOTES;
const notes = bundledNotes?.replace(/^See the assets below to download and install this version\.[^\S\r\n]*$/gm, "");
const releaseTag: string | undefined = import.meta.env.VITE_RELEASE_TAG;

function releaseHeadline(notes: string) {
  const tokens = markdown.parse(notes, {});
  const heading = tokens.findIndex((token, index) =>
    token.type === "heading_open" && token.tag === "h2" && tokens[index + 1]?.content === "Improvements");
  if (heading === -1) return "";
  for (let index = heading + 3; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.level !== 0) continue;
    if (token.type === "heading_open" && (token.tag === "h1" || token.tag === "h2")) break;
    if (token.type !== "bullet_list_open") continue;
    const inline = tokens[index + 3];
    if (inline?.type !== "inline") break;
    return inline.children?.map(child => {
      if (child.type === "softbreak" || child.type === "hardbreak") return " ";
      return child.type === "text" || child.type === "code_inline" || child.type === "image" ? child.content : "";
    }).join("").trim().replace(/\s*\(\d+(?:,\s*\d+)*\)([.!?]?)$/, "$1") ?? "";
  }
  return "";
}

const headline = notes ? releaseHeadline(notes) : "";
const release = releaseTag && notes && headline ? { tag: releaseTag, headline, html: markdown.render(notes) } : null;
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
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLButtonElement>(null);

  return (
    <div className="group/whats-new relative rounded-lg bg-sidebar-accent">
      <button
        ref={card}
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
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
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent finalFocus={card} className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-lg">
          <DialogHeader className="shrink-0 pr-8">
            <DialogTitle>What's new in Memnoter v{announcement.version}</DialogTitle>
          </DialogHeader>
          <div
            className="release-notes min-h-0 overflow-y-auto overscroll-contain pr-1 leading-relaxed"
            onClick={event => {
              if (!(event.target instanceof Element)) return;
              const href = event.target.closest("a")?.getAttribute("href");
              if (!href) return;
              event.preventDefault();
              if (/^(https?:|mailto:)/i.test(href)) openExternalLink(href);
            }}
            dangerouslySetInnerHTML={{ __html: announcement.html }}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}
