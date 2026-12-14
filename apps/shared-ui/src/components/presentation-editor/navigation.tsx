import { ChevronLeft, ChevronRight, Hand, List } from "lucide-react";
import type { PptxEditorInstance, EditorSnapshot } from "@pptx-editor.dev/core/editor";
import { ToolButton } from "../ui/tool-button";
import { usePresentationValue } from "./state";
import { presentationHint } from "./shortcuts";
const navigation = (s: EditorSnapshot) => ({ current: s.currentSlide, count: s.slides.length });
export function SlideNavigation({ editor, railOpen, toggleRail, pan, togglePan }: {
  editor: PptxEditorInstance; railOpen: boolean; toggleRail: () => void; pan: boolean; togglePan?: () => void;
}) {
  const state = usePresentationValue(editor, navigation);
  return <>{togglePan && <ToolButton label="Pan slide" className="presentation-pan" pressed={pan} onClick={togglePan}><Hand /></ToolButton>}<div className="presentation-navigation flex shrink-0 items-center gap-0.5 pr-2"><ToolButton label="Slides" pressed={railOpen} onClick={toggleRail}><List /></ToolButton><ToolButton label="Previous slide" hint={presentationHint("previousSlide")} disabled={state.current <= 0} onClick={() => editor.goToSlide(state.current - 1)}><ChevronLeft /></ToolButton><span className="min-w-14 text-center text-xs text-muted-foreground tabular-nums">{state.count ? state.current + 1 : 0} of {state.count}</span><ToolButton label="Next slide" hint={presentationHint("nextSlide")} disabled={state.current >= state.count - 1} onClick={() => editor.goToSlide(state.current + 1)}><ChevronRight /></ToolButton></div></>;
}
