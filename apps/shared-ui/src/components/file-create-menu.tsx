import { FilePlus, Upload } from "lucide-react";
import { isNativeHost, isTauri } from "@/lib/backend";
import type { DocumentRecord } from "@/lib/documents";
import { DocumentIcon } from "@/lib/document-kinds";
import { addFilesLabel, newDocument, newDocumentLabels, pickPdfs } from "./add-pdf";
import type { ContextMenuItem } from "./ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ToolButton } from "./ui/tool-button";

const documentKinds = ["docx", "pptx", "latex", "markdown"] as const;

type FileCreateProps = {
  moduleId?: string;
  onWordCreated?: (doc: DocumentRecord) => void;
};

export function FileCreateMenuItems({ item: Item, moduleId, onWordCreated }: FileCreateProps & {
  item: typeof ContextMenuItem | typeof DropdownMenuItem;
}) {
  const canUpload = isTauri() || (isNativeHost() && !!moduleId);
  return <>
    {documentKinds.filter(kind => kind !== "markdown" || !isNativeHost()).map(kind => <Item key={kind} onClick={() => newDocument(moduleId, kind, kind === "docx" ? onWordCreated : undefined)}>
      <DocumentIcon kind={kind} />{newDocumentLabels[kind]}
    </Item>)}
    {canUpload && <Item onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Item>}
  </>;
}

export function FileCreateMenu(props: FileCreateProps) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<ToolButton label="Create or add files" />}><FilePlus /></DropdownMenuTrigger>
    <DropdownMenuContent align="end">
      <FileCreateMenuItems item={DropdownMenuItem} {...props} />
    </DropdownMenuContent>
  </DropdownMenu>;
}
