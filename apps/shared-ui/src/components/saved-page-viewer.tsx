import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookText } from "lucide-react";
import { toast } from "sonner";
import type { PdfViewer } from "@/components/pdf-viewer";
import { ReaderTools } from "@/components/reader-tools";
import { Button } from "@/components/ui/button";
import { isTauri } from "@/lib/backend";
import { fromBase64 } from "@/lib/base64";
import { readDocumentContent } from "@/lib/documents";
import { referenceFromSavedPage } from "@/lib/references/library";
import { documentsKey } from "@/lib/use-documents";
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

  const frame = useRef<HTMLIFrameElement>(null);
  const client = useQueryClient();
  const reference = useMutation({
    mutationFn: (text: string) => referenceFromSavedPage(doc.id, text),
    onSuccess: added => {
      void client.invalidateQueries({ queryKey: documentsKey });
      toast(added.quote_id ? `Quote added to ${added.citation_key}` : `In References as ${added.citation_key}`);
    },
    onError: error => toast.error(error instanceof Error ? error.message : String(error)),
  });

  return <div data-saved-page className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <ReaderTools fullscreen={fullscreen} leading={leading} trailing={trailing}>
      <div className="flex shrink-0 gap-1" role="group" aria-label="Page view">
        {(["reader", "snapshot"] as const).map(value => <Button key={value} size="xs" variant={view === value ? "pressed" : "ghost"}
          aria-pressed={view === value} disabled={value === "reader" && !!data && !data.readerHtml}
          onClick={() => setChosen(value)}>{value === "reader" ? "Reader" : "Snapshot"}</Button>)}
      </div>
      {/* Keeps the selection in the page while the button is pressed. */}
      <Button size="xs" variant="outline" disabled={!doc.moduleId || !html || reference.isPending}
        title={doc.moduleId ? undefined : "Move this page to a module first"}
        onMouseDown={event => event.preventDefault()}
        onClick={() => reference.mutate(frame.current?.contentWindow?.getSelection()?.toString().trim() ?? "")}>
        <BookText />Reference
      </Button>
    </ReaderTools>
    {html === undefined
      ? <p role={error ? "alert" : undefined} className={`p-8 text-center text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>
        {error ? error.message : doc.available ? "Loading document…" : "Downloading"}
      </p>
      // No allow-scripts, so nothing in the page runs. Same origin only lets the
      // app read the selection from outside.
      : <iframe ref={frame} title={data!.title} srcDoc={html} sandbox={systemBrowser ? "allow-same-origin" : "allow-same-origin allow-popups allow-popups-to-escape-sandbox"}
        referrerPolicy="no-referrer" className={`min-h-0 w-full flex-1 border-0 ${view === "snapshot" ? "bg-white [color-scheme:light]" : "bg-background"}`} />}
  </div>;
}
