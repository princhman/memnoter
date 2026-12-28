import { FilePlus, PenLine, Shapes, Upload } from "lucide-react";
import { isNativeHost, isTauri } from "@/lib/backend";
import { hasWebShell } from "@/lib/web-shell";
import type { DocumentRecord } from "@/lib/documents";
import { DocumentIcon } from "@/lib/document-kinds";
import { addFilesLabel, newDocument, newDocumentLabels, pickPdfs } from "./add-pdf";
import type { ContextMenuItem, ContextMenuSeparator } from "./ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ToolButton } from "./ui/tool-button";

const documentKinds = ["docx", "pptx", "latex", "markdown"] as const;

type FileCreateProps = {
  moduleId?: string;
  onWordCreated?: (doc: DocumentRecord) => void;
};

export function FileCreateMenuItems({ item: Item, separator: Separator, moduleId, onWordCreated }: FileCreateProps & {
  item: typeof ContextMenuItem | typeof DropdownMenuItem;
  separator: typeof ContextMenuSeparator | typeof DropdownMenuSeparator;
}) {
  const canUpload = isTauri() || hasWebShell() || (isNativeHost() && !!moduleId);
  return <>
    {documentKinds.filter(kind => kind !== "markdown" || !isNativeHost()).map(kind => <Item key={kind} onClick={() => newDocument(moduleId, kind, kind === "docx" ? onWordCreated : undefined)}>
      <DocumentIcon kind={kind} />{newDocumentLabels[kind]}
    </Item>)}
    {!isNativeHost() && <>
      <Item onClick={() => newDocument(moduleId, "handwriting")}><PenLine />{newDocumentLabels.handwriting}</Item>
      <Item onClick={() => newDocument(moduleId, "whiteboard")}><Shapes />{newDocumentLabels.whiteboard}</Item>
    </>}
    {canUpload && <><Separator /><Item onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Item></>}
  </>;
}

export function FileCreateMenu(props: FileCreateProps) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<ToolButton label="Create or add files" />}><FilePlus /></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <FileCreateMenuItems item={DropdownMenuItem} separator={DropdownMenuSeparator} {...props} />
    </DropdownMenuContent>
  </DropdownMenu>;
}
