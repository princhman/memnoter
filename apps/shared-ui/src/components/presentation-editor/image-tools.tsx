import { useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ImageActionsMenu } from "../image-actions-menu";
import { ImageDescriptionFields } from "../image-description-dialog";
import { DropdownMenuItem } from "../ui/dropdown-menu";
export function PresentationImageTools({ editor }: { editor: PptxEditorInstance }) {
  const file = useRef<HTMLInputElement>(null);
  const [describe, setDescribe] = useState(false);
  const selection = useRef(editor.snapshot().selection);
  return <><ImageActionsMenu label="Image actions"><DropdownMenuItem onClick={() => { selection.current = editor.snapshot().selection; file.current?.click(); }}>Replace image</DropdownMenuItem><DropdownMenuItem onClick={() => setDescribe(true)}>Alt text and title</DropdownMenuItem><DropdownMenuItem onClick={() => editor.exec({ type: "resetImage" })}>Reset image</DropdownMenuItem></ImageActionsMenu>
    <input hidden type="file" accept="image/*" ref={file} onChange={async event => {
      const image = event.target.files?.[0]; if (!image) return;
      const bytes = new Uint8Array(await image.arrayBuffer()); const bitmap = await createImageBitmap(image);
      if (JSON.stringify(selection.current) === JSON.stringify(editor.snapshot().selection)) editor.exec({ type: "replaceImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height });
      bitmap.close(); event.target.value = ""; editor.focus();
    }} />
    {describe && <ImageDescriptionFields initialAlt={editor.snapshot().geometry?.altText?.description ?? ""} initialTitle={editor.snapshot().geometry?.altText?.title ?? ""} onClose={() => setDescribe(false)} onApply={(description, title) => { const result = editor.exec({ type: "setAltText", description, title, decorative: false }); if (result.ok) setDescribe(false); editor.focus(); }} />}
  </>;
}
