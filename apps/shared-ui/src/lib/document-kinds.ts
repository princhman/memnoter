import { PresentationViewer } from "./presentation/preload";
import { createElement, lazy, useEffect, useState, type ComponentType } from "react";
import { AudioLines, FileText, FileType2, PenLine, Presentation, SquareSigma, TextInitial } from "lucide-react";
import type { PdfViewer } from "@/components/pdf-viewer";
import type { ComponentProps } from "react";

type Viewer = ComponentType<ComponentProps<typeof PdfViewer>>;

// React may hold a Suspense fallback for ~300 ms even after a cached import.
// Mount the viewer as soon as its module resolves, including on the first open.
function fileViewer(importViewer: () => Promise<Viewer>) {
  let loaded: Viewer | undefined;
  let pending: Promise<Viewer> | undefined;
  function load() {
    return pending ??= importViewer().then(viewer => loaded = viewer).catch(error => {
      pending = undefined;
      throw error;
    });
  }
  function FileViewer(props: ComponentProps<typeof PdfViewer>) {
    const [Component, setComponent] = useState(() => loaded);
    useEffect(() => {
      if (Component) return;
      let active = true;
      void load().then(viewer => {
        if (active) setComponent(() => viewer);
      }, error => {
        if (active) setComponent(() => { throw error; });
      });
      return () => { active = false; };
    }, [Component]);
    return Component ? createElement(Component, props)
      : createElement("p", { className: "p-8 text-center text-sm text-muted-foreground" }, "Loading document…");
  }
  return { load, FileViewer };
}

const pdf = fileViewer(() => import("@/components/pdf-viewer").then(m => m.PdfViewer));
const word = fileViewer(() => import("@/components/word-editor").then(m => m.WordEditor));

const markdown = fileViewer(() => import("@/components/markdown-document").then(m => m.MarkdownDocument));

export function prepareViewer(kind: DocumentKind) {
  if (kind === "pdf") void pdf.load().catch(() => {});
  if (kind === "markdown") void markdown.load().catch(() => {});
  if (kind === "docx") void word.load().catch(() => {});
  if (kind === "handwriting") void handwriting.load().catch(() => {});
}

const handwriting = fileViewer(() => import("@/components/handwriting-document").then(m => m.HandwritingDocument));

export const documentKinds = {
  pdf: { kind: "pdf", label: "PDF", subject: "PDF", extensions: ["pdf"], mime: "application/pdf", icon: FileText, editable: false, viewer: pdf.FileViewer },
  docx: { kind: "docx", label: "Document", subject: "document", extensions: ["docx"], mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", icon: TextInitial, editable: true, viewer: word.FileViewer },
  latex: { kind: "latex", label: "LaTeX", subject: "LaTeX document", extensions: ["tex"], mime: "application/vnd.memnoter.latex+zip", icon: SquareSigma, editable: true, viewer: lazy(() => import("@/components/latex-editor/document").then(m => ({ default: m.LatexDocument }))) },
  markdown: { kind: "markdown", label: "Markdown", subject: "Markdown file", extensions: ["md", "markdown"], mime: "text/markdown", icon: FileType2, editable: true, viewer: markdown.FileViewer },
  pptx: { kind: "pptx", label: "Presentation", subject: "presentation", extensions: ["pptx"], mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", icon: Presentation, editable: true, viewer: PresentationViewer },
  handwriting: { kind: "handwriting", label: "Handwriting", subject: "handwriting document", extensions: ["memink"], mime: "application/vnd.memnoter.handwriting", icon: PenLine, editable: true, viewer: handwriting.FileViewer },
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

export const fileSize = (bytes: number) => bytes < 1024 * 1024
  ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const addedDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** What a file row says about a file on hover. */
export function documentDetails(doc: { kind: DocumentKind; available: boolean; pageCount: number | null; size: number; createdAt: number }) {
  const pages = doc.kind === "pdf" && doc.pageCount !== null ? documentLabel({ ...doc, available: true }) : null;
  return [
    [documentKinds[doc.kind].label, pages, fileSize(doc.size)].filter(Boolean).join(", "),
    `Added ${addedDate.format(doc.createdAt)}`,
    ...(doc.available ? [] : ["Downloading"]),
  ];
}

export function DocumentIcon({ kind, className }: { kind: DocumentKind; className?: string }) {
  return createElement(documentKinds[kind].icon, { className });
}
