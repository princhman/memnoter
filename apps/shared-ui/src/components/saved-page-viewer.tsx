import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookText, Highlighter, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { PdfViewer } from "@/components/pdf-viewer";
import { ReaderTools } from "@/components/reader-tools";
import { SavedPageSelection } from "@/components/saved-page-selection";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { fileUrl, isTauri } from "@/lib/backend";
import { fromBase64 } from "@/lib/base64";
import { documentPath, readDocumentContent } from "@/lib/documents";
import { deleteQuote, highlightSavedPage, referenceFromSavedPage, useReferences } from "@/lib/references/library";
import { findRanges } from "@/lib/references/marks";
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

const address = (url: string) => url.split("#")[0].replace(/\/+$/, "");

/** Marks the quotes and highlights in the framed page. */
function markPage(frame: HTMLIFrameElement | null, texts: string[]) {
  const view = frame?.contentWindow as (Window & typeof globalThis) | null | undefined;
  if (!view?.document.body || !view.CSS?.highlights) return;
  view.CSS.highlights.set("memnoter", new view.Highlight(...findRanges(view.document.body, texts)));
}

/** The file's text. The desktop app streams it, far faster than through a command. */
async function readPage(id: string) {
  if (isTauri()) return (await fetch(fileUrl(await documentPath({ id })))).text();
  return new TextDecoder().decode(fromBase64((await readDocumentContent({ id })).base64));
}

/** A saved web page, offline: nothing in it can run or load. */
export function SavedPageViewer({ doc, fullscreen = false, leading, trailing }: ComponentProps<typeof PdfViewer>) {
  const { data, error } = useQuery({
    queryKey: ["saved-page", doc.id, doc.contentId],
    queryFn: async () => parseSavedPage(await readPage(doc.id)),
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
  const { data: library } = useReferences(doc.moduleId ?? "", !!doc.moduleId);
  const saved = useMemo(() => {
    const here = (list: { id: string; url: string; text: string }[] = []) => list.filter(each => !!data && address(each.url) === address(data.url));
    return { quotes: here(library?.quotes), highlights: here(library?.highlights) };
  }, [library, data]);
  const texts = useMemo(() => [...saved.quotes, ...saved.highlights].map(each => each.text), [saved]);
  const [loaded, setLoaded] = useState(0);
  useEffect(() => markPage(frame.current, texts), [texts, loaded]);
  const remove = useMutation({
    mutationFn: deleteQuote,
    onSettled: () => client.invalidateQueries({ queryKey: documentsKey }),
    onError: error => toast.error(error instanceof Error ? error.message : String(error)),
  });
  const shorten = (title: string) => title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title;
  const highlight = useMutation({
    mutationFn: (text: string) => highlightSavedPage(doc.id, text),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: documentsKey });
      toast(`Highlighted in “${shorten(data?.title || "this page")}”`);
    },
    onError: error => toast.error(error instanceof Error ? error.message : String(error)),
  });
  const reference = useMutation({
    mutationFn: (text: string) => referenceFromSavedPage(doc.id, text),
    onSuccess: added => {
      void client.invalidateQueries({ queryKey: documentsKey });
      const title = shorten(added.title);
      toast(added.quote_id ? `Quote added to “${title}”` : `“${title}” is in References`);
    },
    onError: error => toast.error(error instanceof Error ? error.message : String(error)),
  });

  return <div data-saved-page className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <ReaderTools fullscreen={fullscreen} leading={leading} trailing={trailing}>
      <div className="flex shrink-0 gap-1" role="group" aria-label="Page view">
        {(["reader", "snapshot"] as const).map(value => <Button key={value} size="xs" variant={view === value ? "pressed" : "ghost"}
          aria-pressed={view === value} disabled={value === "reader" && !!data && !data.readerHtml}
          onClick={() => setChosen(value)}>{value === "reader" ? "Reader" : "Snapshot"}</Button>)}
      </div>
      {saved.highlights.length > 0 && <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="xs" variant="ghost" />}><Highlighter />Highlights ({saved.highlights.length})</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72">
          {saved.highlights.map(highlight => <DropdownMenuItem key={highlight.id} variant="destructive"
            aria-label={`Remove highlight: ${highlight.text}`} onClick={() => remove.mutate(highlight.id)}>
            <Trash2 /><span className="truncate">{highlight.text}</span>
          </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>}
      <Button size="xs" variant="outline" disabled={!doc.moduleId || !html || reference.isPending}
        title={doc.moduleId ? "Reference the whole page" : "Move this page to a module first"}
        onClick={() => reference.mutate("")}>
        <BookText />Reference
      </Button>
    </ReaderTools>
    {!!doc.moduleId && !!html && <SavedPageSelection key={view} frame={frame} onReference={reference.mutate} onHighlight={highlight.mutate} />}
    {html === undefined
      ? <p role={error ? "alert" : undefined} className={`p-8 text-center text-sm ${error ? "text-destructive" : "text-muted-foreground"}`}>
        {error ? error.message : doc.available ? "Loading document…" : "Downloading"}
      </p>
      // No allow-scripts, so nothing in the page runs. Same origin only lets the
      // app read the selection from outside.
      : <iframe ref={frame} onLoad={() => setLoaded(count => count + 1)} title={data!.title} srcDoc={html} sandbox={systemBrowser ? "allow-same-origin" : "allow-same-origin allow-popups allow-popups-to-escape-sandbox"}
        referrerPolicy="no-referrer" className={`min-h-0 w-full flex-1 border-0 ${view === "snapshot" ? "bg-white [color-scheme:light]" : "bg-background"}`} />}
  </div>;
}
