import { documentKinds } from "@/lib/document-kinds";
import blankPresentationUrl from "@/assets/blank.pptx?url";
import blankDocumentUrl from "@/assets/blank.docx?url";
import { documentName } from "@/lib/pdf-state";
import { MiddleTruncate } from "./middle-truncate";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { registerCommand, useCommand } from "@/lib/commands";
import { isNativeHost, isTauri, postNativeEvent } from "@/lib/backend";
import { addDocumentBytes, pickDocuments, type DocumentRecord } from "@/lib/documents";
import { useDocuments, documentsKey } from "@/lib/use-documents";
import { useModules } from "@/lib/modules";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Button } from "./ui/button";
import { toast } from "sonner";

export const DROP_PDFS_EVENT = "memnoter:drop-pdfs";
export function dropPdfs(files: File[], moduleId?: string) {
  window.dispatchEvent(new CustomEvent(DROP_PDFS_EVENT, { detail: { files, moduleId } }));
}
const PICK_PDFS_EVENT = "memnoter:pick-pdfs";
// Opens the file picker for a module, or asks which module first.
export function pickPdfs(moduleId?: string) {
  if (isNativeHost() && moduleId) { postNativeEvent("pickPdfs", { moduleId }); return; }
  window.dispatchEvent(new CustomEvent(PICK_PDFS_EVENT, { detail: { moduleId } }));
}
const NEW_DOCUMENT_EVENT = "memnoter:new-document";
export function newDocument(moduleId?: string, kind: "docx" | "pptx" = "docx") {
  window.dispatchEvent(new CustomEvent(NEW_DOCUMENT_EVENT, { detail: { moduleId, kind } }));
}
let blankDocument: Promise<ArrayBuffer> | undefined;
function blankBytes() {
  return blankDocument ??= fetch(blankDocumentUrl).then(response => { if (!response.ok) throw new Error("Could not create document"); return response.arrayBuffer(); });
}
export function AddPdf() {
  const navigate = useNavigate();
  useEffect(() => { void blankBytes().catch(() => {}); }, []);
  const location = useRouterState({ select: state => state.location });
  const matches = useRouterState({ select: state => state.matches });
  const { data: modules = [] } = useModules();
  const client = useQueryClient();
  const { data: documents = [] } = useDocuments();
  useEffect(() => {
    const unregister = documents.map(doc => registerCommand({ id: `document.open.${doc.id}`, title: documentName(doc.name), keywords: [doc.moduleName, documentKinds[doc.kind].label, "file"], run: () => navigate({ to: "/files/$documentId", params: { documentId: doc.id } }) }));
    return () => unregister.forEach(remove => remove());
  }, [documents, navigate]);
  const [pending, setPending] = useState<{ files: File[]; create?: "docx" | "pptx" } | null>(null);
  const [busy, setBusy] = useState(false);
  const match = matches.find(match => "moduleId" in match.params);
  const reader = matches.find(match => "documentId" in match.params);
  const readerId = reader && "documentId" in reader.params ? reader.params.documentId : undefined;
  const readerModule = documents.find(doc => doc.id === readerId)?.moduleId;
  const moduleId = "module" in location.search && typeof location.search.module === "string" ? location.search.module
    : match && "moduleId" in match.params ? String(match.params.moduleId) : readerModule;
  async function add(target: string, files: File[], create?: "docx" | "pptx") {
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
        const bytes = create === "pptx" ? await fetch(blankPresentationUrl).then(response => { if (!response.ok) throw new Error("Could not create presentation"); return response.arrayBuffer(); }) : await blankBytes();
        const doc = await store(create === "pptx" ? "Untitled presentation.pptx" : "Untitled document.docx", new Uint8Array(bytes));
        client.setQueriesData<DocumentRecord[]>({ queryKey: documentsKey, predicate: query => query.queryKey.length === 1 || query.queryKey[1] === target }, records => records ? [...records.filter(record => record.id !== doc.id), doc] : [doc]);
        await navigate({ to: "/files/$documentId", params: { documentId: doc.id } });
      } else if (files.length) {
        for (const file of files) {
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
  function pick(target = moduleId) {
    if (!isTauri()) return;
    if (target) return void add(target, []);
    setPending({ files: [] });
  }
  useCommand({ id: "pdf.add", title: "Add file…", run: () => pick() });
  function create(target = moduleId ?? (modules.length === 1 ? modules[0]?.id : undefined), kind: "docx" | "pptx" = "docx") {
    void import("@/components/word-editor");
    if (target) void add(target, [], kind);
    else setPending({ files: [], create: kind });
  }
  useCommand({ id: "document.new", title: "New document", run: () => create() });
  useCommand({ id: "presentation.new", title: "New presentation", run: () => create(undefined, "pptx") });
  const latestCreate = useRef(create);
  latestCreate.current = create;
  useEffect(() => {
    const receive = (event: Event) => latestCreate.current((event as CustomEvent<{ moduleId?: string; kind?: "docx" | "pptx" }>).detail.moduleId, (event as CustomEvent<{ kind?: "docx" | "pptx" }>).detail.kind);
    window.addEventListener(NEW_DOCUMENT_EVENT, receive);
    return () => window.removeEventListener(NEW_DOCUMENT_EVENT, receive);
  }, []);
  // Listeners outlive renders, so they call through the latest picker.
  const latestPick = useRef(pick);
  latestPick.current = pick;
  useEffect(() => {
    const receive = (event: Event) => latestPick.current((event as CustomEvent<{ moduleId?: string }>).detail.moduleId);
    window.addEventListener(PICK_PDFS_EVENT, receive);
    return () => window.removeEventListener(PICK_PDFS_EVENT, receive);
  }, []);
  // The drop event carries File objects without serializing their bytes.
  useEffect(() => {
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<{ files: File[]; moduleId?: string }>).detail;
      if (detail.moduleId) void add(detail.moduleId, detail.files);
      else setPending({ files: detail.files });
    };
    window.addEventListener(DROP_PDFS_EVENT, receive);
    return () => window.removeEventListener(DROP_PDFS_EVENT, receive);
  }, [client]);
  return <>
    <Dialog open={pending !== null} onOpenChange={open => { if (!open && !busy) setPending(null); }}>
      <DialogContent><DialogHeader><DialogTitle>{pending?.create ? "New document in a module" : "Add files to a module"}</DialogTitle></DialogHeader>
        <div className="grid gap-1">{modules.map(module => <Button key={module.id} variant="ghost" disabled={busy} onClick={() => void add(module.id, pending?.files ?? [], pending?.create)}><MiddleTruncate text={module.name} /></Button>)}</div>
        {!modules.length && <p className="text-sm text-muted-foreground">Create a module first.</p>}
      </DialogContent>
    </Dialog>
  </>;
}
