import { useCallback, useEffect } from "react";
import { useRouter } from "@tanstack/react-router";
import { useModuleSectionScope } from "@/components/module-section-menu";
import { acceptsAppShortcut, action, matchesShortcut } from "@/lib/shortcuts";
import { reviewHomeState } from "@/lib/review-resume";

export function useOpenStatistics() {
  const router = useRouter();
  const scope = useModuleSectionScope();
  return useCallback(async () => {
    const location = router.state.location;
    if (location.pathname === "/statistics") return;
    await router.navigate({
      to: "/statistics",
      search: { module: scope },
      state: { reviewHome: reviewHomeState(location) },
    });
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
  return useCallback(() => {
    const { state } = router.state.location;
    const home = state.reviewHome;
    if (home && home.index < state.__TSR_index) {
      router.history.go(home.index - state.__TSR_index);
    } else {
      void router.navigate({ to: "/review", search: { module: home ? home.module : scope }, replace: true, state: {} });
    }
  }, [router, scope]);
}
