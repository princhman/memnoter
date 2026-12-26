import { PresentationViewer } from "./presentation/preload";
import { createElement, lazy } from "react";
import { AudioLines, FileText, FileType2, PenLine, Presentation, SquareSigma, TextInitial } from "lucide-react";
import { fileViewer, type DocumentViewerProps, type Viewer } from "./file-viewer";

export function prepareViewer(kind: DocumentKind) {
  const viewer = documentKinds[kind];
  if ("load" in viewer) void viewer.load().catch(() => {});
}

function HandwritingPlaceholder({ trailing }: DocumentViewerProps) {
  return createElement("div", { className: "flex flex-1 flex-col items-center justify-center gap-3 p-8 text-sm text-muted-foreground" },
    "Open on iPad", trailing);
}

export const documentKinds = {
  pdf: { kind: "pdf", label: "PDF", subject: "PDF", extensions: ["pdf"], mime: "application/pdf", icon: FileText, editable: false, ...fileViewer(() => import("@/components/pdf-viewer").then(m => ({ default: m.PdfViewer }))) },
  docx: { kind: "docx", label: "Document", subject: "document", extensions: ["docx"], mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", icon: TextInitial, editable: true, ...fileViewer(() => import("@/components/word-editor").then(m => ({ default: m.WordEditor }))) },
  latex: { kind: "latex", label: "LaTeX", subject: "LaTeX document", extensions: ["tex"], mime: "application/vnd.memnoter.latex+zip", icon: SquareSigma, editable: true, viewer: lazy(() => import("@/components/latex-editor/document").then(m => ({ default: m.LatexDocument }))) },
  markdown: { kind: "markdown", label: "Markdown", subject: "Markdown file", extensions: ["md", "markdown"], mime: "text/markdown", icon: FileType2, editable: true, ...fileViewer(() => import("@/components/markdown-document").then(m => ({ default: m.MarkdownDocument }))) },
  pptx: { kind: "pptx", label: "Presentation", subject: "presentation", extensions: ["pptx"], mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", icon: Presentation, editable: true, viewer: PresentationViewer },
  handwriting: { kind: "handwriting", label: "Handwriting", subject: "handwriting document", extensions: ["memink"], mime: "application/vnd.memnoter.handwriting", icon: PenLine, editable: false, viewer: HandwritingPlaceholder },
  recording: { kind: "recording", label: "Recording", subject: "recording", extensions: ["m4a"], mime: "audio/mp4", icon: AudioLines, editable: false, viewer: lazy(() => import("@/components/recording-viewer").then(m => ({ default: m.RecordingViewer }))) },
} satisfies Record<string, { kind: string; label: string; subject: string; extensions: string[]; mime: string; icon: typeof FileText; editable: boolean; viewer: Viewer }>;
export type DocumentKind = keyof typeof documentKinds;
// Recordings are made in the app, never imported as files.
export const documentExtensions = Object.values(documentKinds).filter(kind => kind.kind !== "recording").flatMap(kind => kind.extensions);
export function acceptsDocument(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension === "zip" || extension === "doc" || extension === "ppt" || documentExtensions.some(item => item === extension);
}
export function documentDisplayName(name: string) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && [...documentExtensions, "zip"].some(extension => extension === name.slice(dot + 1).toLowerCase()) ? name.slice(0, dot) : name;
}
export function documentDownloadName(name: string, kind: DocumentKind) {
  if (kind === "markdown") return name.replace(/\.(?:md|markdown)$/i, "") + ".md";
  const extension = documentKinds[kind].extensions[0];
  return name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`;
}
export function documentLabel(doc: { kind: DocumentKind; available: boolean; pageCount: number | null }) {
  if (!doc.available) return "Downloading";
  if (doc.kind === "pdf" && doc.pageCount !== null) return doc.pageCount === 1 ? "1 page" : `${doc.pageCount} pages`;
  return documentKinds[doc.kind].label;
}

export function DocumentIcon({ kind, className }: { kind: DocumentKind; className?: string }) {
  return createElement(documentKinds[kind].icon, { className });
}
