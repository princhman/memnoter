import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { useQuery } from "@tanstack/react-query";
import type { PdfViewer } from "@/components/pdf-viewer";
import { ReaderTools } from "@/components/reader-tools";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/lib/backend";
import { fromBase64 } from "@/lib/base64";
import { readDocumentContent } from "@/lib/documents";
import { frameDocument, parseSavedPage, readerDocument, type ReaderColours } from "@/lib/references/saved-page";

function readColours(): ReaderColours {
  const styles = getComputedStyle(document.documentElement);
  const colour = (name: string) => styles.getPropertyValue(name).trim();
  return { background: colour("--background"), foreground: colour("--foreground"), muted: colour("--muted-foreground"), link: colour("--link") };
}

/** The frame can't see the app's theme, so hand it the colours. */
function useReaderColours() {
  const [colours, setColours] = useState(readColours);
  useEffect(() => {
    const observer = new MutationObserver(() => setColours(readColours()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return colours;
}

/** A saved web page, offline: nothing in it can run or load. */
export function SavedPageViewer({ doc, fullscreen = false, leading, trailing }: ComponentProps<typeof PdfViewer>) {
  const { data, error } = useQuery({
    queryKey: ["saved-page", doc.id, doc.contentId],
    queryFn: async () => parseSavedPage(new TextDecoder().decode(fromBase64((await readDocumentContent({ id: doc.id })).base64))),
    enabled: doc.available,
    staleTime: Infinity,
  });
  const [chosen, setChosen] = useState<"reader" | "snapshot">("reader");
  const view = data && !data.readerHtml ? "snapshot" : chosen;
  const colours = useReaderColours();
  const systemBrowser = isTauri();
  const html = useMemo(() => data && frameDocument(
    view === "reader" ? readerDocument(data, colours) : data.snapshotHtml, data.url, systemBrowser,
  ), [data, view, colours, systemBrowser]);

  return <div data-saved-page className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <ReaderTools fullscreen={fullscreen} leading={leading} trailing={trailing}>
      <div className="flex shrink-0 gap-1" role="group" aria-label="Page view">
        {(["reader", "snapshot"] as const).map(value => <Button key={value} size="xs" variant={view === value ? "pressed" : "ghost"}
          aria-pressed={view === value} disabled={value === "reader" && !!data && !data.readerHtml}
          onClick={() => setChosen(value)}>{value === "reader" ? "Reader" : "Snapshot"}</Button>)}
      </div>
    </ReaderTools>
    {html === undefined
      ? <p role={error ? "alert" : undefined} className={`p-8 text-center text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>
        {error ? error.message : doc.available ? "Loading document…" : "Downloading"}
      </p>
      // No allow-scripts and no allow-same-origin: the page is only looked at.
      : <iframe title={data!.title} srcDoc={html} sandbox={systemBrowser ? "" : "allow-popups allow-popups-to-escape-sandbox"}
        referrerPolicy="no-referrer" className={`min-h-0 w-full flex-1 border-0 ${view === "snapshot" ? "bg-white [color-scheme:light]" : "bg-background"}`} />}
  </div>;
}
