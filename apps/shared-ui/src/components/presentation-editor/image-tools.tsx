import { toast } from "sonner";
import { useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ImageActionsMenu } from "../image-actions-menu";
import { ImageDescriptionFields } from "../image-description-dialog";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";
export function PresentationImageTools({ editor }: { editor: PptxEditorInstance }) {
  const file = useRef<HTMLInputElement>(null);
  const [describe, setDescribe] = useState(false);
  const selection = useRef(editor.snapshot().selection);
  return <><ImageActionsMenu label="Image actions"><DropdownMenuItem onClick={() => { selection.current = editor.snapshot().selection; file.current?.click(); }}>Replace image</DropdownMenuItem><DropdownMenuSub><DropdownMenuSubTrigger>Crop to shape</DropdownMenuSubTrigger><DropdownMenuSubContent>{[["Rectangle", "rect"], ["Rounded rectangle", "roundRect"], ["Ellipse", "ellipse"], ["Triangle", "triangle"], ["Diamond", "diamond"], ["Hexagon", "hexagon"]].map(([label, preset]) => <DropdownMenuItem key={preset} onClick={() => editor.exec({ type: "cropToShape", preset })}>{label}</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub><DropdownMenuSub><DropdownMenuSubTrigger>Transparency</DropdownMenuSubTrigger><DropdownMenuSubContent>{[0, 25, 50, 75, 100].map(value => <DropdownMenuItem key={value} onClick={() => editor.exec({ type: "setImageAdjustments", adjustments: { transparency: value / 100 } })}>{value}%</DropdownMenuItem>)}</DropdownMenuSubContent></DropdownMenuSub><DropdownMenuItem onClick={() => editor.exec({ type: "cropImage", crop: { kind: "fit" } })}>Fit image to frame</DropdownMenuItem><DropdownMenuItem onClick={() => editor.exec({ type: "cropImage", crop: { kind: "fill" } })}>Fill frame</DropdownMenuItem><DropdownMenuItem onClick={() => setDescribe(true)}>Alt text and title</DropdownMenuItem><DropdownMenuItem onClick={() => editor.exec({ type: "resetImage" })}>Reset image</DropdownMenuItem></ImageActionsMenu>
    <input hidden type="file" accept="image/*" ref={file} onChange={async event => {
      const image = event.target.files?.[0]; if (!image) return;
      try {
        const bytes = new Uint8Array(await image.arrayBuffer()); const bitmap = await createImageBitmap(image);
        try {
          const frame = editor.snapshot().geometry;
          if (!frame || JSON.stringify(selection.current) !== JSON.stringify(editor.snapshot().selection)) return;
          const wasCropping = editor.snapshot().image?.cropping ?? false;
          const revision = editor.snapshot().revision;
          const historyGroup = editor.beginHistoryGroup();
          let applied = false;
          try {
            applied = editor.exec({ type: "replaceImage", bytes, mime: image.type, width: bitmap.width, height: bitmap.height }, { historyGroup }).ok;
            const fitted = editor.snapshot().geometry;
            if (applied && fitted && (fitted.x !== frame.x || fitted.y !== frame.y || fitted.cx !== frame.cx || fitted.cy !== frame.cy || fitted.rot !== frame.rot)) applied = editor.exec({ type: "setTransform", nodeId: frame.nodeId, x: frame.x, y: frame.y, cx: frame.cx, cy: frame.cy, rot: frame.rot }, { historyGroup }).ok;
            if (applied && Math.abs(bitmap.width / bitmap.height - frame.cx / frame.cy) > 1e-6) applied = editor.exec({ type: "cropImage", crop: { kind: "fill" } }, { historyGroup }).ok;
          } catch { applied = false; }
          finally { historyGroup.end(); }
          if (!wasCropping && editor.snapshot().image?.cropping) editor.exec({ type: "toggleCrop" });
          if (!applied) {
            if (editor.snapshot().revision !== revision) editor.exec({ type: "undo" });
            toast.error("This picture could not be replaced in its frame.");
          }
        } finally { bitmap.close(); }
      } catch { toast.error("This picture could not be opened."); }
      finally { event.target.value = ""; editor.focus(); }
    }} />
    {describe && <ImageDescriptionFields initialAlt={editor.snapshot().geometry?.altText?.description ?? ""} initialTitle={editor.snapshot().geometry?.altText?.title ?? ""} onClose={() => setDescribe(false)} onApply={(description, title) => { const result = editor.exec({ type: "setAltText", description, title, decorative: false }); if (result.ok) setDescribe(false); editor.focus(); }} />}
  </>;
}
