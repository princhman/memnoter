import { FilePlus, Upload } from "lucide-react";
import { isNativeHost, isTauri } from "@/lib/backend";
import { DocumentIcon } from "@/lib/document-kinds";
import { addFilesLabel, newDocument, newDocumentLabels, pickPdfs } from "./add-pdf";
import type { ContextMenuItem } from "./ui/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { ToolButton } from "./ui/tool-button";

const documentKinds = ["docx", "pptx", "latex"] as const;

export function FileCreateMenuItems({ item: Item, moduleId }: {
  item: typeof ContextMenuItem | typeof DropdownMenuItem;
  moduleId?: string;
}) {
  const canUpload = isTauri() || (isNativeHost() && !!moduleId);
  return <>
    {documentKinds.map(kind => <Item key={kind} onClick={() => newDocument(moduleId, kind)}>
      <DocumentIcon kind={kind} />{newDocumentLabels[kind]}
    </Item>)}
    {canUpload && <Item onClick={() => pickPdfs(moduleId)}><Upload />{addFilesLabel}</Item>}
  </>;
}

export function FileCreateMenu({ moduleId }: { moduleId?: string }) {
  return <DropdownMenu>
    <DropdownMenuTrigger render={<ToolButton label="Create or add files" />}><FilePlus /></DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-max max-w-(--available-width)">
      <FileCreateMenuItems item={DropdownMenuItem} moduleId={moduleId} />
    </DropdownMenuContent>
  </DropdownMenu>;
}
