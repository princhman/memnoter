import { readDocumentZoom, saveDocumentZoom } from "@/lib/document-zoom";
import { useDrawPicture } from "@/components/document-drawing";
import { pictureInk } from "@/lib/document-drawing";
import { isNativeHost } from "@/lib/backend";
import { DocumentZoom } from "../document-zoom";
import { createPortal } from "react-dom";
import { useNativeHistory } from "@/lib/native-history";
import { isWriteAdmitted, watchWriteAdmission } from "@/lib/write-lifecycle";
import { type EditorState } from "@codemirror/state";
import { MiddleTruncate } from "@/components/middle-truncate";
import { TableOfContentsView } from "@/components/table-of-contents-view";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { undo, redo, undoDepth, redoDepth, toggleLineComment } from "@codemirror/commands";
import { setDiagnostics } from "@codemirror/lint";
import { HistoryButtons } from "@/components/undo-redo";
import { Heading, Heading1, Heading2, Heading3, Table, Link, Quote, BookMarked, RefreshCw, MoveHorizontal, Scan, ZoomIn, Bold, Italic, Sigma, List, Plus, MoreHorizontal, PanelRightOpen, FileCode2, Search, FolderOpen, ArrowLeft, Columns2, Code, FileText, ImageIcon, FilePlus2, Upload, Pencil, Star, Trash2, Download, FileArchive, LocateFixed } from "lucide-react";
import { Menu, WordFocus } from "@/components/word-editor/toolbar/shared";
import { ToolButton } from "@/components/ui/tool-button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuGroup, DropdownMenuSeparator, DropdownMenuRadioGroup, DropdownMenuRadioItem } from "@/components/ui/dropdown-menu";
import { PdfViewer } from "@/components/latex-pdf-viewer";
import type { DocumentRecord } from "@/lib/documents";
import { packProject, validateProject, validPath, markerName } from "@/lib/latex/archive";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogClose } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useLatexCompiler } from "@/lib/latex/use-compiler";
import { memoryProject, LatexSession, type LatexProject, type LatexCompiler, type LatexDiagnostic, type CompileState } from "@/lib/latex/project";
import { outline } from "@/lib/latex/source";
import { SourceEditor, wrap } from "./source-editor";
import { LatexContextMenu } from "./context-menu";
import { ProjectName } from "./project-name";
import { LatexFind, type LatexFindHandle } from "./find";
import { hint, ShortcutHint, useLatexShortcuts } from "./shortcuts";
import "./latex-editor.css";
import { pdfByteSource } from "@/lib/pdf-loading";
import { IS_IOS } from "@/lib/platform";

function DiagnosticDetails({ diagnostic }: { diagnostic: LatexDiagnostic }) {
  const { message, file, line, excerpt } = diagnostic;
  return (
    <div className="flex min-w-0 flex-col gap-1 text-left whitespace-normal [overflow-wrap:anywhere]">
      <span>{message}</span>
      {file && <span className="text-xs text-muted-foreground">{file}{line > 0 && `, line ${line}`}</span>}
      {excerpt && <pre className="whitespace-pre-wrap font-mono text-xs text-muted-foreground">{excerpt}</pre>}
    </div>
  );
}

const previewRecord: DocumentRecord = { id: "latex-preview", name: "Preview.pdf", moduleId: null, moduleName: null, size: 0, pageCount: 0, createdAt: 0, available: true, kind: "pdf", contentId: "sample" };
type Layout = "source" | "both" | "pdf";
function download(name: string, content: BlobPart) {
  const url = URL.createObjectURL(new Blob([content])); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function LatexEditor({ project, documentId, initialName = "Untitled article", onRename, onChange, trackImport, readOnly = false, onSourceView, leading, trailing, fullscreen, selectPlaceholder, onOpened, compiler: suppliedCompiler, onClose, onOpenBeside }: { project: LatexProject; documentId?: string; readOnly?: boolean; onSourceView?: (view: EditorView | null) => void; fullscreen?: boolean; selectPlaceholder?: boolean; onOpened?: () => void; leading?: ReactNode; trailing?: ReactNode; trackImport?: (work: Promise<void>) => void; initialName?: string; onRename?: (name: string) => Promise<void>; onChange?: () => void; compiler?: LatexCompiler; onClose?: () => void; onOpenBeside?: () => void }) {
  const [headerHost, setHeaderHost] = useState<HTMLElement | null>(null);
  const draw = useDrawPicture();
  useLayoutEffect(() => { setHeaderHost(fullscreen ? document.getElementById("pdf-toolbar") : null); }, [fullscreen]);
  const [name, setName] = useState(initialName.replace(/\.tex$/i, "")), [renaming, setRenaming] = useState(false);
  useLayoutEffect(() => setName(initialName.replace(/\.tex$/i, "")), [initialName]);
  const [manualZoom, updateZoom] = useState(() => readDocumentZoom(documentId));
  const setManualZoom = useCallback((value: number | null) => {
    saveDocumentZoom(documentId, value);
    updateZoom(value);
  }, [documentId]);
  const [pageWidth, setPageWidth] = useState<number>();
  const [previewWidth, setPreviewWidth] = useState(0);
  const zoom = manualZoom ?? (pageWidth && previewWidth ? Math.max(0.25, Math.min(3, (previewWidth - 32) / pageWidth)) : 1);
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const [path, setPath] = useState(project.mainFile), [layout, setLayout] = useState<Layout>("both"), [width, setWidth] = useState(1440), [split, setSplit] = useState(50), [finding, setFinding] = useState<{ replace: boolean } | null>(null), [state, setState] = useState<CompileState>({ compiling: false, result: { diagnostics: [], ms: 0 } }), [entries, setEntries] = useState(() => outline(String(project.read(project.mainFile) ?? "")));
  const editorStates = useRef(new Map<string, EditorState>());
  const [activeHeading, setActiveHeading] = useState<string | null>(null);
  const activeHeadingRef = useRef<string | null>(null), activeLine = useRef(1), entriesRef = useRef(entries);
  entriesRef.current = entries;
  const updateActiveHeading = useCallback((line: number) => {
    activeLine.current = line;
    let low = 0, high = entriesRef.current.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (entriesRef.current[middle].line <= line) low = middle + 1;
      else high = middle;
    }
    const entry = entriesRef.current[Math.max(0, low - 1)];
    const id = entry ? String(entry.from) : null;
    if (id !== activeHeadingRef.current) { activeHeadingRef.current = id; setActiveHeading(id); }
  }, []);
  useEffect(() => updateActiveHeading(activeLine.current), [entries, updateActiveHeading]);
  const tocItems = useMemo(() => entries.map(entry => ({ ...entry, id: String(entry.from), pos: entry.from, originalLevel: entry.level, textContent: entry.title, isScrolledOver: String(entry.from) === activeHeading })), [entries, activeHeading]);
  const sourceScrollContainer = useCallback(() => view.current?.scrollDOM ?? null, []);
  // Errors are actionable immediately. Citation/reference/box warnings belong
  // to the settled exact pass, never a speculative or unconverged preview.
  const diagnostics = useMemo(() => state.result.diagnostics.filter(d => d.severity === "error" || (state.result.finalPass && !state.result.instant)), [state.result]);
  const errors = diagnostics.filter(d => d.severity === "error"), warnings = diagnostics.filter(d => d.severity !== "error");
  const exactPdf = state.downloadablePdf;
  const { compiler, native, sync, availability, packageProgress, retry } = useLatexCompiler(suppliedCompiler, documentId);
  const presented = useCallback((source: { read(): Uint8Array }) => native?.presented(source.read()), [native]);
  const [pdfHighlight, setPdfHighlight] = useState<{page: number; x: number; y: number; width: number; height: number}>();
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const sourceJump = useRef<{ file: string; line: number } | null>(null);
  const [writeBlocked, setBlocked] = useState(!isWriteAdmitted());
  useEffect(() => watchWriteAdmission(setBlocked), []);
  const blocked = writeBlocked || readOnly;
  const [filesVersion, refreshFiles] = useState(0);
  const [fileAction, setFileAction] = useState<{ kind: "new" | "rename" | "delete"; path: string } | null>(null);
  const [fileName, setFileName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const header = useRef<HTMLDivElement>(null);
  const findHandle = useRef<LatexFindHandle>(null);
  const [compilingVisible, setCompilingVisible] = useState(false);
  useEffect(() => { if (!state.compiling) { setCompilingVisible(false); return; } const timer = setTimeout(() => setCompilingVisible(true), 800); return () => clearTimeout(timer); }, [state.compiling]);
  const pdfSource = useMemo(() => state.result.pdf ? pdfByteSource(state.result.pdf) : null, [state.result.pdf]);
  const previewPane = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null), session = useRef<LatexSession | null>(null), outlineTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), pathRef = useRef(path);
  pathRef.current = path;
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const updateHistory = useCallback(() => {
    const editor = view.current;
    setCanUndo(!!editor && undoDepth(editor.state) > 0);
    setCanRedo(!!editor && redoDepth(editor.state) > 0);
  }, []);
  useNativeHistory({
    enabled: () => !!view.current?.hasFocus && !!view.current.dom.getClientRects().length && !view.current.state.readOnly && !view.current.composing,
    undo: () => { if (view.current) undo(view.current); },
    redo: () => { if (view.current) redo(view.current); },
  }, project);
  useEffect(() => { if (!compiler) return; const next = new LatexSession(project, compiler, setState); session.current = next; next.schedule(0); return () => { next.dispose(); if (session.current === next) session.current = null; clearTimeout(outlineTimer.current); }; }, [project, compiler]);
  useLayoutEffect(() => { if (!root.current) return; const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width)); observer.observe(root.current); return () => observer.disconnect(); }, []);
  const changed = useCallback(() => { updateHistory(); onChange?.(); session.current?.schedule(); clearTimeout(outlineTimer.current); outlineTimer.current = setTimeout(() => { setEntries(outline(String(project.read(pathRef.current) ?? ""))); }, 600); }, [project, onChange, updateHistory]);
  const onView = useCallback((next: EditorView | null) => {
    view.current = next; updateHistory(); onSourceView?.(next);
    const target = sourceJump.current;
    if (next && target && target.file === pathRef.current) {
      sourceJump.current = null;
      const line = next.state.doc.line(Math.min(Math.max(target.line, 1), next.state.doc.lines));
      next.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    }
  }, [onSourceView, updateHistory]);
  useLayoutEffect(() => {
    const element = previewPane.current; if (!element) return;
    const fit = () => { if (element.clientWidth > 0) setPreviewWidth(element.clientWidth); };
    const observer = new ResizeObserver(fit); observer.observe(element); fit(); return () => observer.disconnect();
  }, []);
  const narrow = width < 850, visible = narrow && layout === "both" ? "source" : availability.kind === "unavailable" && layout === "both" ? "source" : layout;
  const text = project.isText(path);
  const sourceNotice = project.textIssue(path) ?? (visible === "source" && availability.kind === "unavailable" ? availability.message : null);
  const jump = (line: number, y: "start" | "center" = "center") => { const editor = view.current; if (!editor) return; const target = editor.state.doc.line(Math.min(Math.max(line, 1), editor.state.doc.lines)); editor.dispatch({ selection: { anchor: target.from }, effects: EditorView.scrollIntoView(target.from, { y }) }); editor.focus(); };
  useEffect(() => { if (!view.current) return; const editor = view.current; editor.dispatch(setDiagnostics(editor.state, diagnostics.filter(d => d.file === path && d.line > 0).map(d => { const line = editor.state.doc.line(Math.min(Math.max(1, d.line), editor.state.doc.lines)); return { from: line.from, to: line.to, severity: d.severity, message: d.message }; }))); }, [path, diagnostics]);
  useEffect(() => { const value = project.read(path); setEntries(typeof value === "string" ? outline(value) : []); }, [project, path, filesVersion]);
  async function showInPdf() {
    const editor = view.current; if (!sync || !editor || !state.result.pdf) return;
    try {
      const point = await sync.forward(pathRef.current, editor.state.doc.lineAt(editor.state.selection.main.head).number);
      if (!point) return;
      setLayout(narrow ? "pdf" : "both");
      // A phone shows the PDF pane only after this layout change renders.
      let frames = 0;
      const place = () => {
        const page = previewPane.current?.querySelector<HTMLElement>(`[data-pdf-page="${point.page}"]`);
        const bounds = page?.getBoundingClientRect();
        if (!bounds?.width || !bounds.height) { if (++frames < 10) requestAnimationFrame(place); return; }
        const [x, y, width, height] = point.rect;
        setPdfHighlight({page:point.page,x:x*zoomRef.current/bounds.width,y:y*zoomRef.current/bounds.height,width:Math.max(3,width)*zoomRef.current/bounds.width,height:Math.max(3,height)*zoomRef.current/bounds.height});
        clearTimeout(highlightTimer.current); highlightTimer.current = setTimeout(() => setPdfHighlight(undefined), 1400);
      };
      requestAnimationFrame(place);
    } catch (error) { toast.error(String(error)); }
  }
  async function showSource(point: {page: number; x: number; y: number}) {
    if (!sync) return;
    try {
      const target = await sync.inverse(point.page, point.x, point.y);
      if (!target || typeof project.read(target.file) !== "string") return;
      setLayout(narrow ? "source" : "both");
      if (path === target.file && view.current) jump(target.line);
      else { sourceJump.current = target; setPath(target.file); }
    } catch (error) { toast.error(String(error)); }
  }
  useEffect(() => () => clearTimeout(highlightTimer.current), []);
  function insert(value: string) { const editor = view.current; if (!editor || editor.state.readOnly || !editor.dom.getClientRects().length || !canFormat) return; const { from, to } = editor.state.selection.main; editor.dispatch({ changes: { from, to, insert: value }, selection: { anchor: from + (value.includes("{}") ? value.indexOf("{}") + 1 : value.includes("\\item ") ? value.indexOf("\\item ") + 6 : value.startsWith("\\[") ? value.indexOf("  ") + 2 : value.length) }, userEvent: "input" }); editor.focus(); }
  async function zip() { download(name + ".zip", await packProject(project)); }
  function action(kind: "new" | "rename" | "delete", path = "") { if (!isWriteAdmitted() || readOnly) return; setFileAction({ kind, path }); setFileName(path); }
  function available(path: string) { return validPath(path) && path.toLowerCase() !== markerName && ![...project.files.keys()].some(other => other !== fileAction?.path && other.toLowerCase() === path.toLowerCase()); }
  function applyFileAction() {
    if (!fileAction || !isWriteAdmitted() || readOnly) return;
    if (fileAction.kind === "rename" && fileName === fileAction.path) { setFileAction(null); return; }
    if (fileAction.kind === "delete") {
      if (fileAction.path === project.mainFile) { toast.error("Set another main file before deleting this file"); return; }
      editorStates.current.delete(fileAction.path); project.remove(fileAction.path); if (path === fileAction.path) setPath(project.mainFile);
    } else {
      if (!available(fileName) || (fileAction.kind === "rename" && fileAction.path === project.mainFile && !/\.tex$/i.test(fileName))) { toast.error("Choose a unique relative file name. The main file must end in .tex"); return; }
      const value = fileAction.kind === "new" ? "" : project.files.get(fileAction.path);
      if (value === undefined) return;
      const candidate = new Map(project.files);
      if (fileAction.kind === "rename") candidate.delete(fileAction.path);
      candidate.set(fileName, value);
      try { validateProject(memoryProject(candidate, fileAction.path === project.mainFile ? fileName : project.mainFile)); } catch (error) { toast.error(String(error)); return; }
      project.write(fileName, value);
      if (fileAction.kind === "rename" && fileName !== fileAction.path) {
        editorStates.current.delete(fileAction.path); editorStates.current.delete(fileName); project.remove(fileAction.path);
        if (project.mainFile === fileAction.path) project.mainFile = fileName;
      }
      setPath(fileName);
      if (visible === "pdf") setLayout(narrow ? "source" : "both");
    }
    refreshFiles(value => value + 1); changed(); setFileAction(null);
  }
  async function addFiles(files: File[], insertImages = false) {
    if (!isWriteAdmitted() || readOnly) return;
    const source = insertImages && canFormat ? view.current : null;
    const work = (async () => {
      for (const file of files) {
        if (file.size > 50 * 1024 * 1024 || project.files.size >= 500) throw new Error("Project file limit exceeded");
        const value = new Uint8Array(await file.arrayBuffer());
        let target = file.name, index = 1;
        while (project.files.has(target)) target = file.name.replace(/(\.[^.]+)?$/, `-${index++}$1`);
        if (!validPath(target) || target.toLowerCase() === markerName) throw new Error("Invalid project file name");
        validateProject(memoryProject([...project.files, [target, value]], project.mainFile));
        project.write(target, value);
        if (source && source === view.current && file.type.startsWith("image/")) insert(`\\includegraphics[width=\\linewidth]{${target}}`);
      }
      refreshFiles(value => value + 1); changed();
    })();
    trackImport?.(work);
    try { await work; } catch (error) { toast.error(String(error)); }
  }
  const inserts = [
    ["Image", "\\includegraphics[width=\\linewidth]{}", ImageIcon],
    ["Table", "\\begin{tabular}{ll}\n  Heading & Value \\\\\n  A & B\n\\end{tabular}", Table],
    ["Citation", "\\cite{}", Quote],
    ["Reference", "\\ref{}", BookMarked],
    ["Link", "\\href{}{Link}", Link],
  ] as const;
  const recompile = compiler ? () => session.current?.schedule(0) : undefined;
  const canPreview = availability.kind !== "unavailable";
  const togglePreview = () => {
    const next = visible === "source" ? narrow ? "pdf" : "both" : "source";
    setLayout(next);
    if (next === "pdf" && view.current?.hasFocus) root.current?.focus();
    if (next === "source") requestAnimationFrame(() => view.current?.focus());
  };
  const switchFile = () => header.current?.querySelector<HTMLButtonElement>('button[aria-label="Project files"]')?.click();
  const openFind = (replace = false) => {
    if (!text) setPath(project.mainFile);
    if (visible === "pdf") setLayout(narrow ? "source" : "both");
    setFinding({ replace });
  };
  const downloadPdf = () => { if (exactPdf && session.current?.state.downloadablePdf === exactPdf) download(name + ".pdf", exactPdf); };
  const addProjectFiles = () => { if (isWriteAdmitted() && !readOnly) fileInput.current?.click(); };
  const navigable = (d: LatexDiagnostic) => d.line > 0 && project.isText(d.file);
  const jumpToDiagnostic = (d: LatexDiagnostic) => {
    setLayout(narrow || !canPreview ? "source" : "both");
    if (d.file === path && view.current) {
      requestAnimationFrame(() => jump(d.line));
    } else {
      sourceJump.current = { file: d.file, line: d.line };
      setPath(d.file);
    }
  };
  const navigableErrors = errors.filter(navigable);
  const nextError = () => {
    const editor = view.current;
    const line = editor?.state.doc.lineAt(editor.state.selection.main.head).number;
    const index = navigableErrors.findIndex(error => error.file === path && error.line === line);
    const next = navigableErrors.slice(index + 1).find(error => error.file !== path || error.line !== line)
      ?? navigableErrors[0];
    if (next) jumpToDiagnostic(next);
  };
  const headings = ["section", "subsection", "subsubsection"];
  const math = "\\[\n  \n\\]";
  const list = "\\begin{itemize}\n  \\item \n\\end{itemize}";
  const canShowInPdf = !!sync && !!state.result.pdf && text && visible !== "pdf";
  const sourceReadOnly = blocked || !!project.textIssue(path);
  const canFormat = !sourceReadOnly && text && visible !== "pdf";
  const findSource = () => openFind();
  useLatexShortcuts(root, header, [
    ...(recompile ? [{ id: "latex.compile", run: recompile }] : []),
    ...(canPreview ? [{ id: "latex.preview", run: togglePreview }] : []),
    { id: "latex.files", run: switchFile },
    ...(!blocked ? [
      { id: "latex.new-file", run: () => action("new") },
      { id: "latex.add-files", run: addProjectFiles },
    ] : []),
    ...(navigableErrors.length ? [{ id: "latex.error", run: nextError }] : []),
    ...(exactPdf ? [{ id: "latex.download", run: downloadPdf }] : []),
    ...(canShowInPdf ? [{ id: "latex.show-pdf", source: true, run: showInPdf }] : []),
    { id: "find.open", title: "Find in LaTeX source", source: true, run: findSource },
    { id: "find.replace", title: "Find and replace in LaTeX", run: () => openFind(true) },
    ...(finding && text && visible !== "pdf" ? [
      { id: "find.next", title: "Next LaTeX match", source: true, run: () => findHandle.current?.step(false) },
      { id: "find.previous", title: "Previous LaTeX match", source: true, run: () => findHandle.current?.step(true) },
    ] : []),
    ...(canFormat ? [
      { id: "latex.comment", source: true, run: () => { if (view.current) toggleLineComment(view.current); } },
      { id: "text.bold", title: "Bold in LaTeX", source: true, run: () => { if (view.current) wrap(view.current, "textbf"); } },
      { id: "text.italic", title: "Italic in LaTeX", source: true, run: () => { if (view.current) wrap(view.current, "textit"); } },
      ...headings.map((command, index) => ({
        id: `heading.${index + 1}`, title: `LaTeX heading ${index + 1}`, source: true,
        run: () => { if (view.current) wrap(view.current, command); },
      })),
      { id: "math.block", title: "LaTeX display math", source: true, run: () => insert(math) },
      { id: "list.bullet", title: "LaTeX bullet list", source: true, run: () => insert(list) },
    ] : []),
  ], findSource, recompile);
  const compact = width < 560;
  const compileStatus = (packageProgress || diagnostics.length > 0 || compilingVisible) ? (
      <div className="shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums">{packageProgress ? (compact ? "Downloading…" : "Downloading package") : diagnostics.length ? <Menu label={errors.length ? `${errors.length} ${errors.length === 1 ? "error" : "errors"}` : `${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"}`}>
        {([["Errors", errors], ["Warnings", warnings]] as const).map(([label, rows]) => rows.length > 0 && <DropdownMenuGroup key={label} aria-label={label}>
          <div className="px-1.5 py-1 text-xs font-medium text-muted-foreground">{label}</div>
          {rows.map((d, index) => navigable(d) ? (
            <DropdownMenuItem key={index} className="max-w-[min(28rem,var(--available-width))]" onClick={() => jumpToDiagnostic(d)}><DiagnosticDetails diagnostic={d} /></DropdownMenuItem>
          ) : (
            <div key={index} className="max-w-[min(28rem,var(--available-width))] px-1.5 py-1 text-sm"><DiagnosticDetails diagnostic={d} /></div>
          ))}
        </DropdownMenuGroup>)}
        {navigableErrors.length > 0 && <DropdownMenuItem onClick={nextError}>Jump to next LaTeX error<ShortcutHint id="latex.error" /></DropdownMenuItem>}
      </Menu> : compilingVisible ? "Compiling…" : null}</div>
  ) : null;
  const headerControls = <div ref={header} className="latex-header-controls flex shrink-0 items-center gap-1">
      {visible !== "source" && <Menu label="Zoom" disabled={!pdfSource} chevron={!compact} className="w-auto px-1" icon={<span className="text-xs tabular-nums">{Math.round(zoom * 100)}%</span>}>
        <DocumentZoom inMenu percent={Math.round(zoom * 100)} canDecrease={zoom > 0.25} canIncrease={zoom < 3}
          outHint={hint("pdf.zoom-out")} inHint={hint("pdf.zoom-in")}
          decrease={() => setManualZoom(Math.max(25, Math.round(zoom * 100) - 10) / 100)}
          increase={() => setManualZoom(Math.min(300, Math.round(zoom * 100) + 10) / 100)} />
        <DropdownMenuItem className={manualZoom === null ? "bg-accent text-accent-foreground" : undefined} onClick={() => setManualZoom(null)}><MoveHorizontal />Fit width</DropdownMenuItem>
        <DropdownMenuItem className={manualZoom === 1 ? "bg-accent text-accent-foreground" : undefined} onClick={() => setManualZoom(1)}><Scan />Actual size</DropdownMenuItem>
        <DropdownMenuSeparator />
        {[50, 75, 125, 150, 200].map(percent => <DropdownMenuItem key={percent} className={manualZoom === percent / 100 ? "bg-accent text-accent-foreground" : undefined} onClick={() => setManualZoom(percent / 100)}><ZoomIn />{percent}%</DropdownMenuItem>)}
      </Menu>}
      <Menu label="View" chevron={!compact} hint={canPreview ? hint("latex.preview") : undefined} icon={visible === "both" ? <Columns2 /> : visible === "pdf" ? <FileText /> : <Code />}>
        <DropdownMenuRadioGroup value={visible} onValueChange={value => setLayout(value as Layout)}>
          {(["source", "both", "pdf"] satisfies Layout[]).filter(mode => mode !== "both" || (!narrow && canPreview)).map(mode => <DropdownMenuRadioItem key={mode} value={mode} showIndicator={false} disabled={mode === "pdf" && !canPreview && !pdfSource}>
            {mode === "both" ? <Columns2 /> : mode === "source" ? <Code /> : <FileText />}
            {mode === "both" ? "Source and PDF" : mode === "source" ? "Source" : "PDF"}</DropdownMenuRadioItem>)}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator /><DropdownMenuItem disabled={!recompile} onClick={recompile}><RefreshCw />Recompile LaTeX<ShortcutHint id="latex.compile" /></DropdownMenuItem>
        {IS_IOS && !!sync && text && visible !== "pdf" && <DropdownMenuItem disabled={!canShowInPdf} onClick={() => { void showInPdf(); }}><LocateFixed />Show in PDF<ShortcutHint id="latex.show-pdf" /></DropdownMenuItem>}</Menu>
      {!narrow && <ToolButton label="Open PDF beside source" disabled={!state.result.pdf || visible === "both"} onClick={() => { if (onOpenBeside) onOpenBeside(); else setLayout("both"); }}><PanelRightOpen /></ToolButton>}
      <ToolButton label={sourceReadOnly ? "Find" : "Find and replace"} hint={hint(sourceReadOnly ? "find.open" : "find.replace")} aria-expanded={!!finding && text && visible !== "pdf"} onClick={() => openFind(!sourceReadOnly)}><Search /></ToolButton>
      <Menu label="Project files" chevron={!compact} hint={hint("latex.files")} icon={<FolderOpen />}>
        <DropdownMenuGroup aria-label="Files">
          {[...project.files.keys()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map(file => (
            <DropdownMenuItem key={file} aria-label={file} aria-description={file === project.mainFile ? "Main file" : undefined} aria-current={file === path ? "true" : undefined} title={file} className={file === path ? "bg-accent text-accent-foreground" : ""} onClick={() => { setPath(file); if (visible === "pdf") setLayout(narrow ? "source" : "both"); }}>
              {/\.(png|jpe?g|gif|webp|svg)$/i.test(file) ? <ImageIcon /> : /\.pdf$/i.test(file) ? <FileText /> : <FileCode2 />}
              <MiddleTruncate text={file} />
              {file === project.mainFile && <span className="ml-auto text-muted-foreground" title="Main file"><Star className="size-3.5" /></span>}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={blocked} onClick={() => action("new")}><FilePlus2 />New file<ShortcutHint id="latex.new-file" /></DropdownMenuItem>
          <DropdownMenuItem disabled={blocked} onClick={addProjectFiles}><Upload />Add images or files<ShortcutHint id="latex.add-files" /></DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem disabled={blocked} onClick={() => action("rename", path)}><Pencil />Rename current file</DropdownMenuItem>
          <DropdownMenuItem disabled={blocked || !/\.tex$/i.test(path) || path === project.mainFile} onClick={() => { if (!isWriteAdmitted() || readOnly) return; project.mainFile = path; refreshFiles(value => value + 1); changed(); }}><Star />Set current file as main</DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={blocked || path === project.mainFile} onClick={() => action("delete", path)}><Trash2 />Delete current file</DropdownMenuItem>
      </Menu>
      <DropdownMenu><DropdownMenuTrigger render={<ToolButton label="More options" />}><MoreHorizontal /></DropdownMenuTrigger><DropdownMenuContent>
        <DropdownMenuItem disabled={blocked} onClick={() => setRenaming(true)}><Pencil />Rename project</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem title={`Download ${path}`} onClick={() => download(path, project.files.get(path) ?? "")}><Download />Download <MiddleTruncate text={path} /></DropdownMenuItem>
          <DropdownMenuItem onClick={() => { void zip().catch(error => toast.error(String(error))); }}><FileArchive />Download project .zip</DropdownMenuItem>
          <DropdownMenuItem disabled={!exactPdf} onClick={downloadPdf}><FileText />Download PDF<ShortcutHint id="latex.download" /></DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent></DropdownMenu>
  </div>;
  return <WordFocus.Provider value={() => visible !== "pdf" ? view.current?.contentDOM ?? false : false}><div ref={root} tabIndex={-1} className="latex-editor flex h-full min-h-0 flex-col bg-background text-foreground" data-latex-editor onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void addFiles(Array.from(event.dataTransfer.files), true); } }} onClickCapture={event => { if ((event.metaKey || event.ctrlKey) && event.target instanceof Element && event.target.closest(".cm-content")) { event.preventDefault(); const editor = view.current; const position = editor?.posAtCoords({ x: event.clientX, y: event.clientY }); if (editor && position !== null && position !== undefined) editor.dispatch({selection:{anchor:position}}); void showInPdf(); } }} onPaste={event => { const files = Array.from(event.clipboardData.files); if (files.length) { event.preventDefault(); void addFiles(files, true); } }}>
    {isNativeHost() ? <header className="latex-reader-header flex min-h-10 shrink-0 items-center gap-1 px-2">
      <div className="mr-auto min-w-0">{compileStatus}</div>{headerControls}
    </header> : fullscreen && headerHost ? createPortal(<>{!compact && <>{compileStatus}{headerControls}</>}{trailing}</>, headerHost) : <header className="latex-reader-header flex min-h-10 shrink-0 items-center gap-2 px-3">
      {leading ?? <ToolButton label="Back to files" onClick={onClose}><ArrowLeft /></ToolButton>}
      <span className="min-w-0 flex-1 truncate text-sm">{!leading && name}</span>
      {!compact && <>{compileStatus}{headerControls}</>}{trailing}
    </header>}
    {!isNativeHost() && compact && <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-end gap-1 px-2">
      <div className="mr-auto min-w-0">{compileStatus}</div>{headerControls}
    </div>}
    {readOnly && <p className="px-3 py-1 text-xs text-muted-foreground">Open for editing in another pane</p>}
    <ProjectName name={name} open={renaming} onOpenChange={setRenaming} onRename={async next => { if (onRename) await onRename(next); setName(next.replace(/\.tex$/i, "")); }} />
    <input ref={fileInput} type="file" multiple className="hidden" onChange={event => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
    <Dialog open={fileAction !== null} onOpenChange={open => { if (!open) setFileAction(null); }}>
      <DialogContent>
        <form onSubmit={event => { event.preventDefault(); applyFileAction(); }}>
          <DialogHeader><DialogTitle className="[overflow-wrap:anywhere]">{fileAction?.kind === "delete" ? "Delete " + fileAction.path + "?" : fileAction?.kind === "rename" ? "Rename file" : "New file"}</DialogTitle></DialogHeader>
          {fileAction?.kind !== "delete" && <div className="grid gap-2 pt-4">
            <Label htmlFor="latex-file-name">File name</Label>
            <Input id="latex-file-name" autoFocus required value={fileName} onChange={event => setFileName(event.target.value)} />
            {fileAction?.kind === "rename" && <p className="text-sm text-muted-foreground">References such as \input and \includegraphics are not updated. Update references to this file after renaming.</p>}
          </div>}
          <DialogFooter className="mt-4">
            <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
            <Button type="submit" variant={fileAction?.kind === "delete" ? "destructive" : "default"} disabled={blocked || (fileAction?.kind !== "delete" && !fileName.trim())}>
              {fileAction?.kind === "delete" ? "Delete" : fileAction?.kind === "rename" ? "Rename" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    {visible !== "pdf" && text && <LatexContextMenu showInPdf={canShowInPdf ? () => { void showInPdf(); } : undefined} view={view} host={root} insert={insert} inserts={inserts} />}
    {visible !== "pdf" && text && <div className="latex-toolbar flex h-9 shrink-0 items-center gap-x-4 overflow-x-auto px-2 [scrollbar-width:none] [&>div]:shrink-0" role="toolbar" aria-label="LaTeX formatting">
      <HistoryButtons canUndo={canFormat && canUndo} canRedo={canFormat && canRedo}
        onUndo={() => { if (view.current) { undo(view.current); view.current.focus(); } }}
        onRedo={() => { if (view.current) { redo(view.current); view.current.focus(); } }} />
      <div className="flex gap-1">
        <Menu disabled={!canFormat} label="Heading" icon={width < 340 ? <Heading /> : undefined} chevron={width >= 340}>
          {headings.map((command, i) => {
            const Icon = [Heading1, Heading2, Heading3][i];
            return <DropdownMenuItem key={command} onClick={() => { if (view.current) wrap(view.current, command); }}>
              <Icon />Heading {i + 1}<ShortcutHint id={`heading.${i + 1}`} />
            </DropdownMenuItem>;
          })}
        </Menu>
        <ToolButton disabled={!canFormat} label="Bold" hint={hint("text.bold")} onClick={() => { if (view.current) wrap(view.current, "textbf"); }}><Bold /></ToolButton>
        <ToolButton disabled={!canFormat} label="Italic" hint={hint("text.italic")} onClick={() => { if (view.current) wrap(view.current, "textit"); }}><Italic /></ToolButton>
      </div>
      <div className="flex gap-1">
        <ToolButton disabled={!canFormat} label="Math block" hint={hint("math.block")} onClick={() => insert(math)}><Sigma /></ToolButton>
        <ToolButton disabled={!canFormat} label="Bullet list" hint={hint("list.bullet")} onClick={() => insert(list)}><List /></ToolButton>
        <Menu disabled={!canFormat} label="Insert" chevron={!compact} icon={<Plus />}>
          {inserts.map(([label, value, Icon]) => <DropdownMenuItem key={label} onClick={() => insert(value)}><Icon />{label}</DropdownMenuItem>)}
          {draw && <DropdownMenuItem onClick={() => { void draw().then(file => { if (file) void addFiles([file], true); }); }}><Pencil />Drawing</DropdownMenuItem>}
          {draw && <EditDrawingItem picture={() => caretPicture(view.current, project)} draw={draw} save={(path, bytes) => {
            if (!isWriteAdmitted() || readOnly) return;
            project.write(path, bytes); refreshFiles(value => value + 1); changed(); recompile?.();
          }} />}
        </Menu>
      </div>
    </div>}
    <div className="relative flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1">
        <section className="relative min-h-0 min-w-0" style={{ display: visible === "pdf" ? "none" : "block", width: visible === "both" ? `${split}%` : "100%" }} aria-label="LaTeX source">
          {text ? <SourceEditor readOnly={readOnly} selectPlaceholder={selectPlaceholder} onOpened={onOpened} states={editorStates.current} onSelection={updateActiveHeading} project={project} path={path} onChange={changed} onView={onView} /> : <BinaryPreview project={project} path={path} />}
          {text && <TableOfContentsView items={tocItems} selectionRootId={activeHeading} resetKey={path}
            scrollContainer={sourceScrollContainer} label={item => item.title} title={item => item.title}
            onNavigate={item => jump(item.line, "start")} />}
          {finding && text && visible !== "pdf" && <LatexFind key={path} ref={findHandle} view={view} request={finding} readOnly={sourceReadOnly} close={() => { setFinding(null); view.current?.focus(); }} />}
          {sourceNotice && <p role="status" className="absolute inset-x-4 bottom-3 max-h-[80%] overflow-y-auto rounded-lg floating-surface p-3 text-xs text-muted-foreground [overflow-wrap:anywhere]">{sourceNotice}</p>}
        </section>
        {visible === "both" && <div role="separator" aria-label="Resize source and PDF" aria-orientation="vertical" aria-valuenow={split} aria-valuemin={25} aria-valuemax={75} tabIndex={0} className="latex-splitter relative z-10 w-1 shrink-0 cursor-col-resize touch-none outline-none" onKeyDown={event => { if (["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); setSplit(value => Math.max(25, Math.min(75, value + (event.key === "ArrowLeft" ? -2 : 2)))); } }} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return; const bounds = event.currentTarget.parentElement?.getBoundingClientRect(); if (bounds) setSplit(Math.max(25, Math.min(75, (event.clientX - bounds.left) / bounds.width * 100))); }} onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)} />}
        <section ref={previewPane} className="latex-preview min-h-0 min-w-0 flex-1 bg-muted/40" style={{ display: visible === "source" ? "none" : "block" }} aria-label="Compiled PDF">
          {!pdfSource && availability.kind === "ready" && <div role="status" className="max-h-full overflow-y-auto p-8 text-sm text-muted-foreground">{packageProgress ? <>Downloading package <span className="tabular-nums">{(packageProgress.bytes / 1048576).toFixed(1)} / {(packageProgress.total / 1048576).toFixed(1)} MB</span></> : errors.length ? (
            <div className="flex flex-col gap-4 text-foreground">
              {errors.map((diagnostic, index) => <DiagnosticDetails key={index} diagnostic={diagnostic} />)}
            </div>
          ) : "Compiling…"}</div>}
          {!pdfSource && availability.kind !== "ready" && <div className="mx-auto flex max-h-full max-w-sm flex-col gap-3 overflow-y-auto p-4 text-sm text-muted-foreground [overflow-wrap:anywhere]" role="status">
            {availability.kind === "installing" || availability.kind === "checking" ? <><span>Setting up LaTeX</span><progress className="latex-setup-progress h-1 w-full" max={availability.kind === "installing" && availability.progress ? availability.progress.total : undefined} value={availability.kind === "installing" && availability.progress ? availability.progress.bytes : undefined} />{availability.kind === "installing" && availability.progress && <span className="text-xs tabular-nums">{(availability.progress.bytes / 1048576).toFixed(1)} / {(availability.progress.total / 1048576).toFixed(1)} MB</span>}</> : <><span>{availability.message}</span>{availability.kind === "failed" && <Button size="sm" variant="ghost" onClick={retry}>Retry</Button>}</>}
          </div>}
          {pdfSource && <PdfViewer doc={previewRecord} fullscreen nativeTools worksheetReference preview={{ source: pdfSource, provisional: state.compiling && state.result.finalPass !== true, onPresented: presented, zoom, onZoom: setManualZoom, onPageWidth: setPageWidth, onPoint: sync ? point => { void showSource(point); } : undefined, highlight: pdfHighlight }} />}
        </section>
      </div>
    </div>
  </div></WordFocus.Provider>;
}
function BinaryPreview({ project, path }: { project: LatexProject; path: string }) {
  const value = project.read(path);
  const source = useMemo(() => value instanceof Uint8Array ? pdfByteSource(value) : null, [value]);
  const url = useMemo(() => value instanceof Uint8Array ? URL.createObjectURL(new Blob([value], { type: path.toLowerCase().endsWith(".pdf") ? "application/pdf" : path.toLowerCase().endsWith(".svg") ? "image/svg+xml" : path.toLowerCase().endsWith(".jpg") ? "image/jpeg" : "image/" + path.split(".").pop()?.toLowerCase() })) : null, [value, path]);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  if (!url || !source) return null;
  return path.toLowerCase().endsWith(".pdf") ? <PdfViewer doc={{ ...previewRecord, id: `latex-${path}` }} fullscreen nativeTools worksheetReference preview={{ source }} /> : <img src={url} alt={path} className="h-full w-full object-contain p-8" />;
}

/** The drawn picture an \\includegraphics on the caret's line names, with its project path. */
function caretPicture(view: EditorView | null, project: LatexProject) {
  if (!view) return null;
  const line = view.state.doc.lineAt(view.state.selection.main.head).text;
  for (const [, name] of line.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)) {
    const path = [name, `${name}.png`].find(candidate => project.read(candidate) instanceof Uint8Array);
    const bytes = path && project.read(path);
    if (path && bytes instanceof Uint8Array) return { path, bytes };
  }
  return null;
}

/** "Edit drawing" when the caret is on a line that includes a picture drawn in the drawing sheet. */
function EditDrawingItem({ picture, draw, save }: { picture: () => { path: string; bytes: Uint8Array } | null; draw: (ink: Uint8Array) => Promise<File | null>; save: (path: string, bytes: Uint8Array) => void }) {
  const [target] = useState(picture);
  const [ink, setInk] = useState<Uint8Array | null>(null);
  useEffect(() => { let live = true; if (target) void pictureInk(target.bytes).then(found => { if (live) setInk(found); }); return () => { live = false; }; }, [target]);
  if (!target || !ink) return null;
  return <DropdownMenuItem onClick={() => { void draw(ink).then(async file => { if (file) save(target.path, new Uint8Array(await file.arrayBuffer())); }); }}><Pencil />Edit drawing</DropdownMenuItem>;
}
