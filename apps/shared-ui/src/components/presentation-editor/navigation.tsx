import { ChevronDown, ChevronLeft, ChevronRight, Hand, List } from "lucide-react";
import type { PptxEditorInstance, EditorSnapshot } from "@pptx-editor.dev/core/editor";
import { IS_IOS } from "@/lib/platform";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/tool-button";
import { usePresentationValue } from "./state";
import { presentationHint } from "./shortcuts";
const navigation = (s: EditorSnapshot) => ({ current: s.currentSlide, count: s.slides.length });
export function SlideNavigation({ editor, railOpen, toggleRail, railId, pan, togglePan }: {
  editor: PptxEditorInstance; railOpen: boolean; railId: string; toggleRail: () => void; pan: boolean; togglePan?: () => void;
}) {
  const state = usePresentationValue(editor, navigation);
  const count = `${state.count ? state.current + 1 : 0} of ${state.count}`;
  return <>
    {togglePan && <ToolButton label="Pan slide" className="presentation-pan" pressed={pan} onClick={togglePan}><Hand /></ToolButton>}
    <div className="presentation-navigation flex shrink-0 items-center gap-0.5 pr-2">
      {!IS_IOS && <ToolButton label="Slides" pressed={railOpen} onClick={toggleRail}><List /></ToolButton>}
      <ToolButton label="Previous slide" hint={presentationHint("previousSlide")} disabled={state.current <= 0} onClick={() => editor.goToSlide(state.current - 1)}><ChevronLeft /></ToolButton>
      {IS_IOS ? <Button variant="ghost" size="sm" className="presentation-slide-picker gap-1 px-2 text-xs tabular-nums"
        aria-label={`Slides, ${count}`} aria-expanded={railOpen} aria-controls={railId} onClick={toggleRail}>
        {count}<ChevronDown className="size-3" />
      </Button> : <span className="min-w-14 text-center text-xs text-muted-foreground tabular-nums">{count}</span>}
      <ToolButton label="Next slide" hint={presentationHint("nextSlide")} disabled={state.current >= state.count - 1} onClick={() => editor.goToSlide(state.current + 1)}><ChevronRight /></ToolButton>
    </div>
  </>;
}
