import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { setDiagnostics } from "@codemirror/lint";
import { Undo2, Redo2, Bold, Italic, Sigma, List, Plus, MoreHorizontal, PanelRightOpen, FileCode2, Search, ListTree, ArrowLeft, Columns2, Code, FileText } from "lucide-react";
import { Menu, WordFocus } from "@/components/word-editor/toolbar/shared";
import { ToolButton } from "@/components/ui/tool-button";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { PdfViewer } from "@/components/pdf-viewer";
import type { DocumentRecord } from "@/lib/documents";
import { sampleProject } from "@/lib/latex/sample";
import { sampleCompiler } from "@/lib/latex/stub-compiler";
import { LatexSession, type LatexProject, type LatexCompiler, type CompileState } from "@/lib/latex/project";
import { outline } from "@/lib/latex/source";
import { SourceEditor, wrap } from "./source-editor";
import { LatexContextMenu } from "./context-menu";
import { ProjectName } from "./project-name";
import { LatexFind } from "./find";
import "./latex-editor.css";
import { pdfByteSource } from "@/lib/pdf-loading";
import JSZip from "jszip";
const sampleRecord: DocumentRecord = { id: "latex-preview", name: "Knowledge that stays with you.pdf", moduleId: "latex-sample", moduleName: "Research", size: 0, pageCount: 15, createdAt: 0, available: true, kind: "pdf", contentId: "sample" };
type Layout = "source" | "both" | "pdf";
function download(name: string, content: BlobPart) {
  const url = URL.createObjectURL(new Blob([content])); const anchor = document.createElement("a"); anchor.href = url; anchor.download = name; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export default function LatexEditor({ project: supplied, compiler = sampleCompiler, onClose, onOpenBeside }: { project?: LatexProject; compiler?: LatexCompiler; onClose?: () => void; onOpenBeside?: () => void }) {
  const [name, setName] = useState("Knowledge that stays with you"), [renaming, setRenaming] = useState(false);
  const project = useMemo(() => supplied ?? sampleProject(), [supplied]);
  const [path, setPath] = useState(project.mainFile), [layout, setLayout] = useState<Layout>("both"), [width, setWidth] = useState(1440), [split, setSplit] = useState(50), [navigation, setNavigation] = useState(true), [zoom, setZoom] = useState(1), [finding, setFinding] = useState(false), [state, setState] = useState<CompileState>({ compiling: false, result: { diagnostics: [], ms: 0 } }), [entries, setEntries] = useState(() => outline(String(project.read(project.mainFile) ?? "")));
  const pdfSource = useMemo(() => state.result.pdf ? pdfByteSource(state.result.pdf) : null, [state.result.pdf]);
  const previewPane = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null), session = useRef<LatexSession | null>(null), outlineTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), pathRef = useRef(path);
  pathRef.current = path;
  useEffect(() => { const next = new LatexSession(project, compiler, setState); session.current = next; next.schedule(0); return () => { next.dispose(); clearTimeout(outlineTimer.current); }; }, [project, compiler]);
  useLayoutEffect(() => { if (!root.current) return; const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width)); observer.observe(root.current); return () => observer.disconnect(); }, []);
  const changed = useCallback(() => { session.current?.schedule(); clearTimeout(outlineTimer.current); outlineTimer.current = setTimeout(() => { setEntries(outline(String(project.read(pathRef.current) ?? ""))); }, 600); }, [project]);
  const openFind = useCallback(() => setFinding(true), []);
  const onView = useCallback((next: EditorView | null) => { view.current = next; }, []);
  useLayoutEffect(() => {
    const element = previewPane.current; if (!element) return;
    const fit = () => { if (element.clientWidth > 0) setZoom(Math.max(0.25, (element.clientWidth - 32) / 595.28)); };
    const observer = new ResizeObserver(fit); observer.observe(element); fit(); return () => observer.disconnect();
  }, []);
  const narrow = width < 850, visible = narrow && layout === "both" ? "source" : layout;
  useEffect(() => { if (narrow) setNavigation(false); }, [narrow]);
  const text = typeof project.read(path) === "string";
  const jump = (line: number) => { const editor = view.current; if (!editor) return; const target = editor.state.doc.line(Math.min(Math.max(line, 1), editor.state.doc.lines)); editor.dispatch({ selection: { anchor: target.from }, effects: EditorView.scrollIntoView(target.from, { y: "center" }) }); editor.focus(); };
  useEffect(() => { if (!view.current) return; const editor = view.current; editor.dispatch(setDiagnostics(editor.state, state.result.diagnostics.filter(d => d.file === path).map(d => { const line = editor.state.doc.line(Math.min(Math.max(1, d.line), editor.state.doc.lines)); return { from: line.from, to: line.to, severity: d.severity, message: d.message }; }))); }, [path, state.result.diagnostics]);
  useEffect(() => { const value = project.read(path); setEntries(typeof value === "string" ? outline(value) : []); }, [project, path]);
  function insert(value: string) { const editor = view.current; if (!editor) return; const { from, to } = editor.state.selection.main; editor.dispatch({ changes: { from, to, insert: value }, selection: { anchor: from + (value.includes("{}") ? value.indexOf("{}") + 1 : value.includes("\\item ") ? value.indexOf("\\item ") + 6 : value.startsWith("\\[") ? value.indexOf("  ") + 2 : value.length) }, userEvent: "input" }); editor.focus(); }
  function selectFile(file: string) { setPath(file); if (narrow) setNavigation(false); }
  async function zip() { const archive = new JSZip(); for (const [name, value] of project.files) archive.file(name, value); download("research.zip", await archive.generateAsync({ type: "blob" })); }
  const inserts = [ ["Image", "\\includegraphics[width=\\linewidth]{}"], ["Table", "\\begin{tabular}{ll}\n  Heading & Value \\\\\n  A & B\n\\end{tabular}"], ["Citation", "\\cite{}"], ["Reference", "\\ref{}"], ["Link", "\\href{}{Link}"] ];
  return <WordFocus.Provider value={() => visible !== "pdf" ? view.current?.contentDOM ?? false : false}><div ref={root} className="latex-editor flex h-full min-h-0 flex-col bg-background text-foreground" data-latex-editor>
    <header className="flex h-12 shrink-0 items-center gap-2 px-3">
      <ToolButton label="Back to notes" onClick={onClose ?? (() => { location.href = location.pathname; })}><ArrowLeft /></ToolButton>
      <div className="flex min-w-0 flex-1 items-center gap-1 text-sm"><span className="min-w-0 truncate"><span className="text-muted-foreground">Research / </span>{name}</span>{!navigation && <span className="shrink-0 text-muted-foreground"> / {path}</span>}</div>
      <div id="pdf-toolbar" className="hidden" />
      <Menu label="Zoom" icon={<span className="text-xs tabular-nums">{Math.round(zoom * 100)}%</span>}>{[0.75, 1, 1.25, 1.5].map(zoom => <DropdownMenuItem key={zoom} onClick={() => setZoom(zoom)}>{Math.round(zoom * 100)}%</DropdownMenuItem>)}</Menu>
      <div className="latex-compile-state w-24 shrink-0 text-right text-xs text-muted-foreground">{state.result.diagnostics.length ? <Menu label={`${state.result.diagnostics.length} ${state.result.diagnostics.length === 1 ? "error" : "errors"}`}>{state.result.diagnostics.map((d, index) => <DropdownMenuItem key={index} onClick={() => { setPath(d.file); setLayout(narrow ? "source" : "both"); setTimeout(() => jump(d.line), 0); }}>{d.file}:{d.line} {d.message}</DropdownMenuItem>)}</Menu> : state.compiling ? "Compiling…" : null}</div>
      <Menu label="View" icon={visible === "both" ? <Columns2 /> : visible === "pdf" ? <FileText /> : <Code />} >{(["source", "both", "pdf"] satisfies Layout[]).filter(mode => !narrow || mode !== "both").map(mode => <DropdownMenuItem key={mode} className={visible === mode ? "bg-accent" : ""} onClick={() => setLayout(mode)}>{mode === "both" ? "Source and PDF" : mode === "source" ? "Source" : "PDF"}</DropdownMenuItem>)}</Menu>
      <ToolButton label="Open PDF beside source" disabled={!state.result.pdf || !onOpenBeside} onClick={() => { onOpenBeside?.(); }}><PanelRightOpen /></ToolButton>
      <DropdownMenu><DropdownMenuTrigger render={<ToolButton label="More options" />}><MoreHorizontal /></DropdownMenuTrigger><DropdownMenuContent>
        <DropdownMenuItem onClick={() => setRenaming(true)}>Rename project</DropdownMenuItem>
        <DropdownMenuItem onClick={() => download(path, project.read(path) ?? "")}>Download {path}</DropdownMenuItem><DropdownMenuItem onClick={() => { void zip(); }}>Download project .zip</DropdownMenuItem><DropdownMenuItem disabled={!state.result.pdf} onClick={() => { if (state.result.pdf) download("research.pdf", state.result.pdf); }}>Download PDF</DropdownMenuItem>
      </DropdownMenuContent></DropdownMenu>
    </header>
    <ProjectName name={name} open={renaming} onOpenChange={setRenaming} onRename={setName} />
    <LatexContextMenu view={view} host={root} insert={insert} inserts={inserts} />
    <div className="latex-toolbar flex h-10 shrink-0 items-center gap-4 px-3" role="toolbar" aria-label="LaTeX formatting">
      <div className="flex gap-1"><ToolButton label="Undo" onClick={() => { if (view.current) undo(view.current); }}><Undo2 /></ToolButton><ToolButton label="Redo" onClick={() => { if (view.current) redo(view.current); }}><Redo2 /></ToolButton></div>
      <div className="flex gap-1"><Menu label="Heading">{["section", "subsection", "subsubsection"].map((command, i) => <DropdownMenuItem key={command} onClick={() => { if (view.current) wrap(view.current, command); }}>Heading {i + 1}</DropdownMenuItem>)}</Menu><ToolButton label="Bold" hint="⌘B" onClick={() => { if (view.current) wrap(view.current, "textbf"); }}><Bold /></ToolButton><ToolButton label="Italic" hint="⌘I" onClick={() => { if (view.current) wrap(view.current, "textit"); }}><Italic /></ToolButton></div>
      <div className="flex gap-1">{width < 520 ? <Menu label="More formatting" icon={<MoreHorizontal />}><DropdownMenuItem onClick={() => insert("\\[\n  \n\\]")}>Math</DropdownMenuItem><DropdownMenuItem onClick={() => insert("\\begin{itemize}\n  \\item \n\\end{itemize}")}>List</DropdownMenuItem>{inserts.map(([label, value]) => <DropdownMenuItem key={label} onClick={() => insert(value)}>{label}</DropdownMenuItem>)}</Menu> : <><ToolButton label="Math" onClick={() => insert("\\[\n  \n\\]")}><Sigma /></ToolButton><ToolButton label="List" onClick={() => insert("\\begin{itemize}\n  \\item \n\\end{itemize}")}><List /></ToolButton><Menu label="Insert" icon={<Plus />}>{inserts.map(([label, value]) => <DropdownMenuItem key={label} onClick={() => insert(value)}>{label}</DropdownMenuItem>)}</Menu></>}</div>
      <div className="ml-auto flex gap-1"><ToolButton label="Find and replace" onClick={openFind}><Search /></ToolButton><ToolButton label="Project files and Contents" pressed={navigation} onClick={() => setNavigation(value => !value)}><ListTree /></ToolButton></div>
    </div>
    <div className="relative flex min-h-0 flex-1">
      {navigation && <aside className="latex-navigation w-52 shrink-0 overflow-y-auto px-3 py-4">
        {project.files.size > 1 && <div className="mb-7 flex flex-col gap-1">{[...project.files.keys()].map(file => <SidebarMenuButton key={file} className="h-7 text-xs" isActive={file === path} onClick={() => selectFile(file)}><FileCode2 /><span>{file}</span></SidebarMenuButton>)}</div>}
        <div className="mb-3 px-2 text-xs text-muted-foreground">Contents</div>{entries.map(entry => <button key={entry.from} className="block w-full truncate rounded-md py-1.5 pr-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground" style={{ paddingLeft: 8 + Math.max(0, entry.level - 2) * 12 }} onClick={() => { jump(entry.line); if (narrow) setNavigation(false); }}>{entry.title}</button>)}
      </aside>}
      <div className="flex min-w-0 flex-1">
        <section className="relative min-h-0 min-w-0" style={{ display: visible === "pdf" ? "none" : "block", width: visible === "both" ? `${split}%` : "100%" }} aria-label="LaTeX source">
          {text ? <SourceEditor project={project} path={path} onChange={changed} onView={onView} openFind={openFind} /> : <BinaryPreview project={project} path={path} />}
          {finding && <LatexFind view={view} close={() => { setFinding(false); view.current?.focus(); }} />}
        </section>
        {visible === "both" && <div role="separator" aria-label="Resize source and PDF" aria-orientation="vertical" aria-valuenow={split} aria-valuemin={25} aria-valuemax={75} tabIndex={0} className="latex-splitter w-1 shrink-0 cursor-col-resize touch-none focus-visible:bg-primary hover:bg-primary" onKeyDown={event => { if (["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); setSplit(value => Math.max(25, Math.min(75, value + (event.key === "ArrowLeft" ? -2 : 2)))); } }} onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)} onPointerMove={event => { if (!event.currentTarget.hasPointerCapture(event.pointerId)) return; const bounds = event.currentTarget.parentElement?.getBoundingClientRect(); if (bounds) setSplit(Math.max(25, Math.min(75, (event.clientX - bounds.left) / bounds.width * 100))); }} onPointerUp={event => event.currentTarget.releasePointerCapture(event.pointerId)} />}
        <section ref={previewPane} className="latex-preview min-h-0 min-w-0 flex-1 bg-muted/40" style={{ display: visible === "source" ? "none" : "block" }} aria-label="Compiled PDF">
          {pdfSource && <PdfViewer doc={sampleRecord} fullscreen nativeTools worksheetReference preview={{ source: pdfSource, zoom }} />}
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
  return path.toLowerCase().endsWith(".pdf") ? <PdfViewer doc={{ ...sampleRecord, id: `latex-${path}` }} fullscreen nativeTools worksheetReference preview={{ source }} /> : <img src={url} alt={path} className="h-full w-full object-contain p-8" />;
}
