import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearch } from "@tanstack/react-router";
import { Layers, Plus } from "lucide-react";
import { IMPORT_ANKI_EVENT, NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { call, capabilities } from "@/lib/backend";
import { studyDay } from "@/lib/card-state";
import { dueCountsKey, useDueCounts } from "@/lib/card-sync";
import { startOfDay, subscribeDay } from "@/lib/day-clock";
import { homeModule, homeActivity, type Activity } from "@/lib/home-activity";
import { useModules } from "@/lib/modules";
import { Button } from "./ui/button";
import { ActivityCalendar } from "./home-charts";

export function Home() {
  const router = useRouter();
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setActions(document.getElementById("home-actions-slot"));
  }, []);
  const { data: modules = [], isSuccess: modulesLoaded } = useModules();
  const { module: scope } = useSearch({ from: "/" });
  const setScope = (module?: string) => {
    void router.navigate({ to: "/", search: { module }, replace: true, resetScroll: false });
  };
  const calendarDay = useSyncExternalStore(subscribeDay, () => startOfDay(Date.now()));
  const { data: study } = useQuery({
    queryKey: [...dueCountsKey, "study-day", calendarDay],
    queryFn: () => studyDay(),
    refetchInterval: 60_000,
  });
  const day = study?.start ?? calendarDay;
  const names = useMemo(() => new Map(modules.map(m => [m.id, m.name || "Untitled module"])), [modules]);
  const selected = homeModule(modules, scope);
  const due = useDueCounts();
  const counts = selected ? due.forModule(selected) : due.total;
  const count = counts.new + counts.learning + counts.review;
  const history = useQuery({
    queryKey: [...dueCountsKey, "home", day],
    queryFn: () => call<Activity[]>("home_activity"),
    gcTime: 0,
  });
  const today = useMemo(() => new Date(day), [day]);
  const activity = useMemo(() => homeActivity((history.data ?? []).filter(row => names.has(row.moduleId)), today, selected),
    [history.data, names, today, selected]);

  return (
    <div className="mx-auto max-w-3xl px-3 pb-10">
      {actions && createPortal(
        <div className="flex items-center gap-1">
          <Button size="sm" variant={modules.length ? "ghost" : "default"} onClick={() => requestApp(NEW_MODULE_EVENT)}>
            <Plus />New module
          </Button>
          {modulesLoaded && !modules.length && capabilities.folderImport && <Button size="sm" variant="secondary" onClick={() => requestApp(IMPORT_ANKI_EVENT)}>
            <Layers />Import Anki deck
          </Button>}
          {count > 0 && <Button size="sm" onClick={() => void router.navigate({ to: "/review", search: { module: selected } })}>
            Review {count} {count === 1 ? "card" : "cards"}
          </Button>}
        </div>, actions)}
      {history.isError ? <div role="alert">Couldn’t load activity. <Button variant="link" onClick={() => void history.refetch()}>Retry</Button></div>
        : history.isSuccess &&
          <ActivityCalendar key={today.getFullYear()} days={activity} today={today} names={names} onSelect={setScope} />}
    </div>
  );
}
