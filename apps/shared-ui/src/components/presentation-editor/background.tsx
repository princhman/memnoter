import { useRef, useState } from "react";
import type { PptxEditorInstance } from "@pptx-editor.dev/core/editor";
import { PaintBucket, ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Picker, ColourPicker } from "../document-pickers";
import { Button } from "../ui/button";
export function PresentationBackground({ editor, disabled }: { editor: PptxEditorInstance; disabled: boolean }) {
  const [allSlides, setAllSlides] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  return <Picker label="Background" icon={<PaintBucket className="size-4" />} disabled={disabled}>{() => <div className="grid gap-2 p-1">
    <div className="flex items-center gap-2"><ColourPicker label="Background colour" icon={<PaintBucket className="size-4" />} disabled={disabled} none="Use layout background" onChange={color => { editor.exec({ type: "setSlideBackground", background: color ? { kind: "solid", color } : null, allSlides }); editor.focus(); }} /><Button variant="ghost" size="sm" onClick={() => file.current?.click()}><ImagePlus className="size-4" />Picture</Button></div>
    <label className="flex items-center gap-2 whitespace-nowrap text-sm"><input className="accent-primary" type="checkbox" checked={allSlides} onChange={event => setAllSlides(event.target.checked)} />Apply to all slides</label>
    <input ref={file} hidden type="file" accept="image/*" onChange={async event => { const image = event.target.files?.[0]; if (!image) return; const handle = JSON.stringify(editor.getDocumentHandle()); const slide = editor.snapshot().currentSlide; const all = allSlides;
      try { const bytes = new Uint8Array(await image.arrayBuffer()); if (handle === JSON.stringify(editor.getDocumentHandle()) && slide === editor.snapshot().currentSlide) { const result = editor.exec({ type: "setSlideBackground", background: { kind: "picture", bytes, mime: image.type }, allSlides: all }); if (!result.ok) toast.error("This background picture could not be applied."); } }
      catch { toast.error("This background picture could not be opened."); }
      finally { event.target.value = ""; editor.focus(); }
    }} />
  </div>}</Picker>;
}
