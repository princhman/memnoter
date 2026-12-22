import { useCallback, useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { useModuleSectionNavigation, useModuleSectionScope } from "@/components/module-section-menu";
import { reviewActionsStore } from "@/lib/review-actions";
import { acceptsAppShortcut, action, matchesShortcut } from "@/lib/shortcuts";

// Statistics is a view of Review. Opened from a review, it keeps that review
// for the way back; from anywhere else it takes the current module.
export function useOpenStatistics() {
  const router = useRouter();
  const scope = useModuleSectionScope();
  return useCallback(async () => {
    if (router.state.location.pathname === "/statistics") return;
    const review = reviewActionsStore.state;
    if (review) review.statistics();
    else await router.navigate({ to: "/statistics", search: { module: scope } });
  }, [router, scope]);
}

export function useStatisticsShortcut(open: () => Promise<void>) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, action("navigation.statistics").keys) || !acceptsAppShortcut(event, true)) return;
      event.preventDefault(); event.stopPropagation();
      void open();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);
}

export function useBackToReview() {
  const router = useRouter();
  const scope = useModuleSectionScope();
  const navigateSection = useModuleSectionNavigation();
  return useCallback(() => {
    if (router.state.location.state.returnTo === "review") router.history.back();
    else void navigateSection("review", scope);
  }, [router, scope, navigateSection]);
}
