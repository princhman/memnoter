import { fromBase64 } from "@/lib/base64";
import { FolderInput } from "lucide-react";
import { markNewLatexDocument } from "@/lib/latex/new-document";
import { blankProject, importProject, packProject } from "@/lib/latex/archive";
import { droppedDocumentGroups, droppedDocuments, requiresModule } from "@/lib/document-drop";
import { documentKinds } from "@/lib/document-kinds";
import blankPresentationUrl from "@/assets/blank.pptx?url";
import blankDocumentUrl from "@/assets/blank.docx?url&inline";
import { documentName } from "@/lib/pdf-state";
import { MiddleTruncate } from "./middle-truncate";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { registerCommand, useCommand } from "@/lib/commands";
import { isNativeHost, isTauri, postNativeEvent } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import { addDocumentBytes, pickDocuments, type DocumentRecord } from "@/lib/documents";
import { useDocuments, documentsKey } from "@/lib/use-documents";
import { useModules } from "@/lib/modules";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { toast } from "sonner";

export const DROP_PDFS_EVENT = "memnoter:drop-pdfs";
export function dropPdfs(files: File[], moduleId?: string | null) {
  window.dispatchEvent(new CustomEvent(DROP_PDFS_EVENT, { detail: { files, moduleId } }));
}
export function receiveDocumentDrop(event: DragEvent, moduleId?: string | null) {
  if (!event.dataTransfer.files.length) return;
  event.preventDefault();
  event.stopPropagation();
  void droppedDocuments(event.dataTransfer).then(files => {
    if (files.length) dropPdfs(files, moduleId);
    else toast.error("The dropped folder contains no files to import.");
  }).catch(error => toast.error(String(error)));
}
export const addFilesLabel = "Add files…";
export const newDocumentLabels = {
  docx: `New ${documentKinds.docx.subject}`,
  pptx: `New ${documentKinds.pptx.subject}`,
  latex: `New ${documentKinds.latex.subject}`,
  markdown: `New ${documentKinds.markdown.subject}`,
  handwriting: `New ${documentKinds.handwriting.subject}`,
  whiteboard: "New whiteboard",
};

type NewDocumentKind = keyof typeof newDocumentLabels;

const PICK_PDFS_EVENT = "memnoter:pick-pdfs";
// An omitted destination opens the chooser; null imports without a module.
export function pickPdfs(moduleId?: string | null) {
  if (isNativeHost() && moduleId) { postNativeEvent("pickPdfs", { moduleId }); return; }
  window.dispatchEvent(new CustomEvent(PICK_PDFS_EVENT, { detail: { moduleId } }));
}
const NEW_DOCUMENT_EVENT = "memnoter:new-document";
type OnCreated = (doc: DocumentRecord) => void;
export function newDocument(moduleId?: string, kind: NewDocumentKind = "docx", onCreated?: OnCreated) {
  window.dispatchEvent(new CustomEvent(NEW_DOCUMENT_EVENT, { detail: { moduleId, kind, onCreated } }));
}
let blankDocument: Uint8Array | undefined;
function blankBytes() {
  return blankDocument ??= fromBase64(blankDocumentUrl.slice(blankDocumentUrl.indexOf(",") + 1));
}
export function AddPdf() {
  const navigate = useNavigate();
  const location = useRouterState({ select: state => state.location });
  const matches = useRouterState({ select: state => state.matches });
  const { data: modules = [], isPending, error, refetch } = useModules();
  const client = useQueryClient();
  const { data: documents = [] } = useDocuments();
  useEffect(() => {
    const unregister = documents.map(doc => registerCommand({ id: `document.open.${doc.id}`, title: documentName(doc.name), icon: documentKinds[doc.kind].icon, keywords: [doc.moduleName ?? "", documentKinds[doc.kind].label, "file"], run: () => navigate({ to: "/files/$documentId", params: { documentId: doc.id } }) }));
    return () => unregister.forEach(remove => remove());
  }, [documents, navigate]);
  const [pending, setPending] = useState<{ files: File[]; create?: NewDocumentKind; onCreated?: OnCreated } | null>(null);
  const [busy, setBusy] = useState(false);
  const match = matches.find(match => "moduleId" in match.params);
  const reader = matches.find(match => "documentId" in match.params);
  const readerId = reader && "documentId" in reader.params ? reader.params.documentId : undefined;
  const readerModule = documents.find(doc => doc.id === readerId)?.moduleId;
  const moduleId = "module" in location.search && typeof location.search.module === "string" ? location.search.module
    : match && "moduleId" in match.params ? String(match.params.moduleId) : readerModule;
  async function add(target: string | null, files: File[], create?: NewDocumentKind, onCreated?: OnCreated) {
    if (target === null && requiresModule(files)) {
      setPending({ files });
      return;
    }
    setBusy(true);
    try {
      async function store(name: string, bytes: Uint8Array) {
        if (/\.doc$/i.test(name)) {
          const conversion = toast("Converting", { duration: Infinity });
          try {
            const { convertDocToDocx } = await import("@/lib/doc-import");
            bytes = await convertDocToDocx(bytes);
            name = name.replace(/\.doc$/i, ".docx");
          } finally { toast.dismiss(conversion); }
        }
        if (/\.ppt$/i.test(name)) {
          const conversion = toast("Converting presentation", { duration: Infinity });
          try {
            const { convertPptToPptx } = await import("@/lib/ppt-import");
            const converted = await convertPptToPptx(bytes); bytes = converted.bytes;
            name = name.replace(/\.ppt$/i, ".pptx");
            if (converted.warnings.length) toast.warning("Some presentation content could not be converted", { description: converted.warnings.join(" "), duration: 15000 });
          } finally { toast.dismiss(conversion); }
        }
        return addDocumentBytes({ moduleId: target, name, bytes });
      }
      if (create) {
        const bytes = create === "handwriting" || create === "whiteboard"
          ? await import("@/components/handwriting-document").then(m => m.blankHandwriting(create === "whiteboard" ? "whiteboard" : "continuous"))
          : create === "markdown" ? new Uint8Array()
          : create === "latex" ? await packProject(blankProject())
          : create === "pptx" ? await fetch(blankPresentationUrl).then(response => { if (!response.ok) throw new Error("Could not create presentation"); return response.arrayBuffer(); })
          : await blankBytes();
        const doc = await store(create === "handwriting" ? "Untitled handwriting.memink" : create === "whiteboard" ? "Untitled whiteboard.memink" : create === "markdown" ? "Untitled.md" : create === "latex" ? "Untitled article.tex" : create === "pptx" ? "Untitled presentation.pptx" : "Untitled document.docx", new Uint8Array(bytes));
        if (create === "latex") markNewLatexDocument(doc.id);
        client.setQueriesData<DocumentRecord[]>({ queryKey: documentsKey, predicate: query => query.queryKey.length === 1 || query.queryKey[1] === target }, records => records ? [...records.filter(record => record.id !== doc.id), doc] : [doc]);
        if (onCreated) onCreated(doc);
        else await navigate({ to: "/files/$documentId", params: { documentId: doc.id } });
      } else if (files.length) {
        for (const group of droppedDocumentGroups(files)) {
          const file = group.files[0];
          try {
            if (group.project) {
              const project = await importProject(group.files);
              const title = file.webkitRelativePath?.split("/")[0] ||
                (/\.zip$/i.test(file.name) ? file.name : project.mainFile);
              const bytes = await packProject(project);
              await store(title.replace(/\.(zip|tex)$/i, "") + ".tex", new Uint8Array(bytes));
            } else await store(file.name, new Uint8Array(await file.arrayBuffer()));
          } catch (error) { toast.error(`${file.name}: ${error instanceof Error ? error.message : error}`); }
        }
      } else {
        for (const result of await pickDocuments({ moduleId: target })) {
          if ("Err" in result) { toast.error(result.Err); continue; }
          if ((result.Ok.kind === "legacy_doc" || result.Ok.kind === "legacy_ppt")) {
            try { await store(result.Ok.name, fromBase64(result.Ok.base64)); }
            catch (error) { toast.error(String(error instanceof Error ? error.message : error)); }
          }
        }
      }
    } catch (error) { toast.error(String(error instanceof Error ? error.message : error)); }
    finally { setBusy(false); setPending(null); void client.invalidateQueries({ queryKey: documentsKey }); }
  }
  function pick(target?: string | null) {
    if (!isTauri() && !hasWebShell()) return;
    if (target !== undefined) return void add(target, []);
    setPending({ files: [] });
  }
  useCommand({ id: "pdf.add", title: addFilesLabel, run: () => pick(moduleId) });
  function create(target = moduleId ?? (modules.length === 1 ? modules[0]?.id : undefined), kind: NewDocumentKind = "docx", onCreated?: OnCreated) {
    if (kind === "docx") void import("@/components/word-editor");
    if (target) void add(target, [], kind, onCreated);
    else setPending({ files: [], create: kind, onCreated });
  }
  useCommand({ id: "document.new", title: newDocumentLabels.docx, run: () => create() });
  useCommand({ id: "presentation.new", title: newDocumentLabels.pptx, run: () => create(undefined, "pptx") });
  useCommand({ id: "latex.new", title: newDocumentLabels.latex, run: () => create(undefined, "latex") });
  useEffect(() => isNativeHost() ? undefined : registerCommand({ id: "markdown.new", title: newDocumentLabels.markdown, run: () => create(undefined, "markdown") }));
  useEffect(() => isNativeHost() ? undefined : registerCommand({ id: "handwriting.new", title: newDocumentLabels.handwriting, run: () => create(undefined, "handwriting") }));
  useEffect(() => isNativeHost() ? undefined : registerCommand({ id: "whiteboard.new", title: newDocumentLabels.whiteboard, run: () => create(undefined, "whiteboard") }));
  const latestCreate = useRef(create);
  latestCreate.current = create;
  useEffect(() => {
    const receive = (event: Event) => {
      const { moduleId, kind, onCreated } = (event as CustomEvent<{ moduleId?: string; kind?: keyof typeof newDocumentLabels; onCreated?: OnCreated }>).detail;
      latestCreate.current(moduleId, kind, onCreated);
    };
    window.addEventListener(NEW_DOCUMENT_EVENT, receive);
    return () => window.removeEventListener(NEW_DOCUMENT_EVENT, receive);
  }, []);
  // Listeners outlive renders, so they call through the latest picker.
  const latestPick = useRef(pick);
  latestPick.current = pick;
  useEffect(() => {
    const receive = (event: Event) => latestPick.current((event as CustomEvent<{ moduleId?: string | null }>).detail.moduleId);
    window.addEventListener(PICK_PDFS_EVENT, receive);
    return () => window.removeEventListener(PICK_PDFS_EVENT, receive);
  }, []);
  // The drop event carries File objects without serializing their bytes.
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ files: File[]; moduleId?: string | null }>).detail;
      if (detail.moduleId !== undefined) void add(detail.moduleId, detail.files);
      else setPending({ files: detail.files });
    };
    window.addEventListener(DROP_PDFS_EVENT, receive);
    return () => window.removeEventListener(DROP_PDFS_EVENT, receive);
  }, [client]);
  const moduleRequired = !!pending && ((!!pending.create && pending.create !== "markdown") || requiresModule(pending.files));
  return <>
    <Dialog open={pending !== null} onOpenChange={open => { if (!open && !busy) setPending(null); }}>
      <DialogContent showCloseButton={!busy}><DialogHeader><DialogTitle className="leading-snug">{pending?.create ? newDocumentLabels[pending.create] : "Choose a destination for the files"}</DialogTitle></DialogHeader>
        {moduleRequired && !pending?.create && <p className="text-sm text-muted-foreground">Unassigned accepts PDFs and Markdown files.</p>}
        {(!moduleRequired || modules.length > 0) && <div className="grid max-h-[50dvh] grid-cols-1 overflow-y-auto overscroll-contain">
          {!moduleRequired && <Button variant="ghost" className="min-w-0 justify-start" disabled={busy} onClick={() => void add(null, pending?.files ?? [], pending?.create, pending?.onCreated)}>
            <FolderInput className="text-muted-foreground" />Unassigned
          </Button>}
          {modules.map(module => <Button key={module.id} variant="ghost" className="min-w-0 justify-start" disabled={busy}
            onClick={() => void add(module.id, pending?.files ?? [], pending?.create, pending?.onCreated)}>
            <FolderInput className="text-muted-foreground" /><MiddleTruncate text={module.name || "Untitled module"} />
          </Button>)}
        </div>}
        {isPending && <p role="status" className="text-sm text-muted-foreground">Loading modules…</p>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
          Could not load modules.
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void refetch()}>Retry</Button>
        </div>}
        {moduleRequired && !modules.length && !isPending && !error && <p className="text-sm text-muted-foreground">Create a module first.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
