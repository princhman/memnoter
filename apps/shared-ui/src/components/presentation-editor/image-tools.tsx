import { MenuIcon } from "./command-menu";
import { Circle, Contrast, Crop, Diamond, Frame, Hexagon, ImagePlus, RectangleHorizontal, RotateCcw, Scan, SquareRoundCorner, Text, Triangle } from "lucide-react";
import { toast } from "sonner";
import { useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { ImageActionsMenu } from "../image-actions-menu";
import { ImageDescriptionFields } from "../image-description-dialog";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubTrigger, DropdownMenuSubContent } from "../ui/dropdown-menu";

const cropShapes = [
  ["Rectangle", RectangleHorizontal, "rect"],
  ["Rounded rectangle", SquareRoundCorner, "roundRect"],
  ["Ellipse", Circle, "ellipse"],
  ["Triangle", Triangle, "triangle"],
  ["Diamond", Diamond, "diamond"],
  ["Hexagon", Hexagon, "hexagon"],
] as const;

export function PresentationImageTools({ editor }: { editor: PptxEditorInstance }) {
  const file = useRef<HTMLInputElement>(null);
  const [describe, setDescribe] = useState(false);
  const selection = useRef(editor.snapshot().selection);
  const picture = editor.snapshot().image;
  return <>
    <ImageActionsMenu label="Image actions">
      <DropdownMenuItem onClick={() => { selection.current = editor.snapshot().selection; file.current?.click(); }}><MenuIcon icon={ImagePlus} />Replace image</DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><MenuIcon icon={Crop} />Crop to shape</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {cropShapes.map(([label, icon, preset]) => <DropdownMenuItem key={preset} className={picture?.shape === preset ? "bg-accent text-accent-foreground" : undefined} onClick={() => editor.exec({ type: "cropToShape", preset })}><MenuIcon icon={icon} />{label}</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onClick={() => editor.exec({ type: "cropImage", crop: { kind: "fit" } })}><MenuIcon icon={Scan} />Fit image to frame</DropdownMenuItem>
      <DropdownMenuItem onClick={() => editor.exec({ type: "cropImage", crop: { kind: "fill" } })}><MenuIcon icon={Frame} />Fill frame</DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger><MenuIcon icon={Contrast} />Transparency</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {[0, 25, 50, 75, 100].map(value => <DropdownMenuItem key={value} className={picture?.transparency === value / 100 ? "bg-accent text-accent-foreground" : undefined} onClick={() => editor.exec({ type: "setImageAdjustments", adjustments: { transparency: value / 100 } })}><MenuIcon icon={Contrast} />{value}%</DropdownMenuItem>)}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onClick={() => editor.exec({ type: "resetImage" })}><MenuIcon icon={RotateCcw} />Reset image</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => setDescribe(true)}><MenuIcon icon={Text} />Alt text and title</DropdownMenuItem>
    </ImageActionsMenu>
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
