import { useEffect } from "react";
import { useModuleSectionNavigation, useModuleSectionScope, type ModuleSection } from "@/components/module-section-menu";
import { acceptsAppShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { useBankGate } from "@/lib/question-bank";

const SECTIONS: readonly ModuleSection[] = ["notes", "files", "questions", "review", "cards", "statistics"];

export function useSectionNavigationShortcuts() {
  const navigateSection = useModuleSectionNavigation();
  const moduleId = useModuleSectionScope();
  const bankEnabled = useBankGate();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const global = SECTIONS.find(section => section !== "notes" && (section !== "questions" || bankEnabled) && matchesShortcut(event, action(`navigation.all.${section}`).keys));
      if (global && acceptsAppShortcut(event, true)) {
        event.preventDefault(); event.stopPropagation();
        void navigateSection(global, undefined, { sharedQuestions: true });
        return;
      }
      const direct = SECTIONS.find(section => (section !== "questions" || bankEnabled) && matchesShortcut(event, action(`navigation.${section}`).keys));
      if (direct && acceptsAppShortcut(event, true)) {
        event.preventDefault(); event.stopPropagation();
        void navigateSection(direct, moduleId);
      }
    };
    // Capture Option navigation before note input (including Option dead keys).
    // Unmodified typing in the editor is never intercepted.
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [navigateSection, moduleId, bankEnabled]);
}
