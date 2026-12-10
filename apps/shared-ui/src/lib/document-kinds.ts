import { createElement, lazy, type ComponentType } from "react";
import { FileText, FileType, Presentation } from "lucide-react";
import type { PdfViewer } from "@/components/pdf-viewer";
import type { ComponentProps } from "react";

type Viewer = ComponentType<ComponentProps<typeof PdfViewer>>;
export const documentKinds = {
  pdf: { kind: "pdf", label: "PDF", extensions: ["pdf"], mime: "application/pdf", icon: FileText, editable: false, viewer: lazy(() => import("@/components/pdf-viewer").then(m => ({ default: m.PdfViewer }))) },
  docx: { kind: "docx", label: "Word", extensions: ["docx"], mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", icon: FileType, editable: true, viewer: lazy(() => import("@/components/word-editor").then(m => ({ default: m.WordEditor }))) },
  latex: { kind: "latex", label: "LaTeX", extensions: ["tex"], mime: "application/vnd.memnoter.latex+zip", icon: FileType, editable: true, viewer: lazy(() => import("@/components/latex-editor/document").then(m => ({ default: m.LatexDocument }))) },
  pptx: { kind: "pptx", label: "PowerPoint", extensions: ["pptx"], mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", icon: Presentation, editable: true, viewer: lazy(() => import("@/components/presentation-editor")) },
} satisfies Record<string, { kind: string; label: string; extensions: string[]; mime: string; icon: typeof FileText; editable: boolean; viewer: Viewer }>;
export type DocumentKind = keyof typeof documentKinds;
export const documentExtensions = Object.values(documentKinds).flatMap(kind => kind.extensions);
export function acceptsDocument(name: string) {
  const extension = name.split(".").pop()?.toLowerCase();
  return extension === "zip" || extension === "doc" || extension === "ppt" || documentExtensions.some(item => item === extension);
}
export function documentDisplayName(name: string) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 && documentExtensions.some(extension => extension === name.slice(dot + 1).toLowerCase()) ? name.slice(0, dot) : name;
}
export function documentDownloadName(name: string, kind: DocumentKind) {
  if (kind === "latex") return name.replace(/\.(tex|zip)$/i, "") + ".zip";
  const extension = documentKinds[kind].extensions[0];
  return name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`;
}
export function documentLabel(doc: { kind: DocumentKind; available: boolean; pageCount: number | null }) {
  return !doc.available ? "Downloading" : doc.kind === "pdf" && doc.pageCount !== null ? `${doc.pageCount} pages` : documentKinds[doc.kind].label;
}

export function DocumentIcon({ kind, className }: { kind: DocumentKind; className?: string }) {
  return createElement(documentKinds[kind].icon, { className });
}
