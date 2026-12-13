import { markNewLatexDocument } from "@/lib/latex/new-document";
import { blankProject, importProject, packProject } from "@/lib/latex/archive";
import { documentKinds } from "@/lib/document-kinds";
import blankPresentationUrl from "@/assets/blank.pptx?url";
import blankDocumentUrl from "@/assets/blank.docx?url&inline";
import { documentName } from "@/lib/pdf-state";
import { MiddleTruncate } from "./middle-truncate";
import { useEffect, useRef, useState } from "react";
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
export const addFilesLabel = "Add files…";
export const newDocumentLabels = {
  docx: "New Word document",
  pptx: "New PowerPoint presentation",
  latex: "New LaTeX document",
};

const PICK_PDFS_EVENT = "memnoter:pick-pdfs";
// An omitted destination opens the chooser; null imports without a module.
export function pickPdfs(moduleId?: string | null) {
  if (isNativeHost() && moduleId) { postNativeEvent("pickPdfs", { moduleId }); return; }
  window.dispatchEvent(new CustomEvent(PICK_PDFS_EVENT, { detail: { moduleId } }));
}
const NEW_DOCUMENT_EVENT = "memnoter:new-document";
export function newDocument(moduleId?: string, kind: "docx" | "latex" | "pptx" = "docx") {
  window.dispatchEvent(new CustomEvent(NEW_DOCUMENT_EVENT, { detail: { moduleId, kind } }));
}
let blankDocument: Uint8Array | undefined;
function blankBytes() {
  return blankDocument ??= Uint8Array.from(atob(blankDocumentUrl.slice(blankDocumentUrl.indexOf(",") + 1)), character => character.charCodeAt(0));
}
export function AddPdf() {
  const navigate = useNavigate();
  const location = useRouterState({ select: state => state.location });
  const matches = useRouterState({ select: state => state.matches });
  const { data: modules = [] } = useModules();
  const client = useQueryClient();
  const { data: documents = [] } = useDocuments();
  useEffect(() => {
    const unregister = documents.map(doc => registerCommand({ id: `document.open.${doc.id}`, title: documentName(doc.name), icon: documentKinds[doc.kind].icon, keywords: [doc.moduleName ?? "", documentKinds[doc.kind].label, "file"], run: () => navigate({ to: "/files/$documentId", params: { documentId: doc.id } }) }));
    return () => unregister.forEach(remove => remove());
  }, [documents, navigate]);
  const [pending, setPending] = useState<{ files: File[]; create?: "docx" | "latex" | "pptx" } | null>(null);
  const [busy, setBusy] = useState(false);
  const match = matches.find(match => "moduleId" in match.params);
  const reader = matches.find(match => "documentId" in match.params);
  const readerId = reader && "documentId" in reader.params ? reader.params.documentId : undefined;
  const readerModule = documents.find(doc => doc.id === readerId)?.moduleId;
  const moduleId = "module" in location.search && typeof location.search.module === "string" ? location.search.module
    : match && "moduleId" in match.params ? String(match.params.moduleId) : readerModule;
  async function add(target: string | null, files: File[], create?: "docx" | "latex" | "pptx") {
    // Unassigned files can only be PDFs; other kinds need a module.
    if (target === null) files = files.filter(file => /\.pdf$/i.test(file.name));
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
        return addDocumentBytes({ moduleId: target, name, bytes: Array.from(bytes) });
      }
      if (create) {
        const bytes = create === "latex" ? await packProject(blankProject())
          : create === "pptx" ? await fetch(blankPresentationUrl).then(response => { if (!response.ok) throw new Error("Could not create presentation"); return response.arrayBuffer(); })
          : await blankBytes();
        const doc = await store(create === "latex" ? "Untitled article.tex" : create === "pptx" ? "Untitled presentation.pptx" : "Untitled document.docx", new Uint8Array(bytes));
        if (create === "latex") markNewLatexDocument(doc.id);
        client.setQueriesData<DocumentRecord[]>({ queryKey: documentsKey, predicate: query => query.queryKey.length === 1 || query.queryKey[1] === target }, records => records ? [...records.filter(record => record.id !== doc.id), doc] : [doc]);
        await navigate({ to: "/files/$documentId", params: { documentId: doc.id } });
      } else if (files.length) {
        const projectFiles = files.some(file => /\.(tex|zip)$/i.test(file.name) || file.webkitRelativePath);
        const imports = projectFiles ? [new File([await packProject(await importProject(files))], files[0].name.replace(/\.(zip|tex)$/i, "") + ".tex")] : files;
        for (const file of imports) {
          try { await store(file.name, new Uint8Array(await file.arrayBuffer())); }
          catch (error) { toast.error(String(error instanceof Error ? error.message : error)); }
        }
      } else {
        for (const result of await pickDocuments({ moduleId: target })) {
          if ("Err" in result) { toast.error(result.Err); continue; }
          if ((result.Ok.kind === "legacy_doc" || result.Ok.kind === "legacy_ppt")) {
            try { await store(result.Ok.name, Uint8Array.from(atob(result.Ok.base64), char => char.charCodeAt(0))); }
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
  function create(target = moduleId ?? (modules.length === 1 ? modules[0]?.id : undefined), kind: "docx" | "latex" | "pptx" = "docx") {
    void import("@/components/word-editor");
    if (target) void add(target, [], kind);
    else setPending({ files: [], create: kind });
  }
  useCommand({ id: "document.new", title: newDocumentLabels.docx, run: () => create() });
  useCommand({ id: "presentation.new", title: newDocumentLabels.pptx, run: () => create(undefined, "pptx") });
  useCommand({ id: "latex.new", title: newDocumentLabels.latex, run: () => create(undefined, "latex") });
  const latestCreate = useRef(create);
  latestCreate.current = create;
  useEffect(() => {
    const receive = (event: Event) => latestCreate.current((event as CustomEvent<{ moduleId?: string; kind?: "docx" | "latex" | "pptx" }>).detail.moduleId, (event as CustomEvent<{ kind?: "docx" | "latex" | "pptx" }>).detail.kind);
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
  return <>
    <Dialog open={pending !== null} onOpenChange={open => { if (!open && !busy) setPending(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{pending?.create ? "New document in a module" : "Choose a destination for the files"}</DialogTitle></DialogHeader>
        <div className="grid gap-1">{!pending?.create && <Button variant="ghost" disabled={busy} onClick={() => void add(null, pending?.files ?? [])}>Unassigned</Button>}{modules.map(module => <Button key={module.id} variant="ghost" disabled={busy} onClick={() => void add(module.id, pending?.files ?? [], pending?.create)}><MiddleTruncate text={module.name} /></Button>)}</div>
        {pending?.create && !modules.length && <p className="text-sm text-muted-foreground">Create a module first.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
