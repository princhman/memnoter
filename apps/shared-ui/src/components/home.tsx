import { useEffect, useLayoutEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { NEW_MODULE_EVENT, requestApp } from "@/lib/app-events";
import { call } from "@/lib/backend";
import { dueCountsKey, useDueCounts } from "@/lib/card-sync";
import { dateKey, homeActivity, type Activity } from "@/lib/home-activity";
import { useModules } from "@/lib/modules";
import { ModuleScopeMenu } from "./review-scope-menu";
import { Button } from "./ui/button";
import { ActivityCalendar, StudyCharts } from "./home-charts";
import { Rediscover } from "./home-notes";

export function Home() {
  const router = useRouter();
  const [picker, setPicker] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setPicker(document.getElementById("home-scope-slot"));
    setActions(document.getElementById("home-actions-slot"));
  }, []);
  const { data: modules = [] } = useModules();
  const [scope, setScope] = useState<string>();
  const [day, setDay] = useState(() => dateKey(new Date()));
  useEffect(() => {
    const timer = setInterval(() => setDay(dateKey(new Date())), 60000);
    return () => clearInterval(timer);
  }, []);
  const names = useMemo(() => new Map(modules.map(m => [m.id, m.name || "Untitled module"])), [modules]);
  const selected = scope && names.has(scope) ? scope : undefined;
  const due = useDueCounts();
  const counts = selected ? due.forModule(selected) : due.total;
  const count = counts.new + counts.learning + counts.review;
  const history = useQuery({
    queryKey: [...dueCountsKey, "home", day],
    queryFn: () => call<Activity[]>("home_activity"),
    gcTime: 0,
  });
  const today = useMemo(() => new Date(day + "T00:00:00"), [day]);
  const activity = useMemo(() => homeActivity((history.data ?? []).filter(row => names.has(row.moduleId)), today, selected),
    [history.data, names, today, selected]);
  const [month, setMonth] = useState(5);

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-3 pb-10">
      {picker && createPortal(<ModuleScopeMenu page="home" selected={selected} onSelect={setScope} />, picker)}
      {actions && createPortal(
        <div className="flex items-center gap-1">
          <Button size="sm" variant={modules.length ? "ghost" : "default"} onClick={() => requestApp(NEW_MODULE_EVENT)}>
            <Plus />New module
          </Button>
          {count > 0 && <Button size="sm" onClick={() => void router.navigate({ to: "/review", search: { module: selected } })}>
            Review {count} {count === 1 ? "card" : "cards"}
          </Button>}
        </div>, actions)}
      {history.isError ? <div role="alert">Couldn’t load activity. <Button variant="link" onClick={() => void history.refetch()}>Retry</Button></div>
        : history.isSuccess && <>
          <ActivityCalendar days={activity.days} today={today} names={names} onSelect={setScope} />
          <Rediscover key={selected ?? ""} selected={selected} notes={activity.notes} modules={modules} today={today} />
          <StudyCharts activity={activity} names={names} selected={selected} onSelect={setScope} month={month} onMonth={setMonth} />
        </>}
    </div>
  );
}
