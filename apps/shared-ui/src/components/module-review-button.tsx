import { useOpenModuleId } from "@/lib/open-module";
import { Link, useLocation, useRouter, useRouterState } from "@tanstack/react-router";
import { useModulePage } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { useDueCounts } from "@/lib/card-sync";
import { CardCounts } from "@/components/card-counts";
import { ArrowLeft } from "lucide-react";

// Reviews the open module's cards; shown beside the breadcrumbs.
export function ModuleReviewButton() {
  const moduleId = useOpenModuleId();
  const { forModule } = useDueCounts();
  const modulePage = useModulePage(moduleId);
  const pathname = useLocation({ select: location => location.pathname });
  const returning = useRouterState({ select: state => state.location.state.returnTo === "review" });
  const { history } = useRouter();
  // Flashcard review has nothing to do with questions or worksheets.
  if (!moduleId || pathname === "/questions" || (modulePage === "questions" && pathname === `/${moduleId}`)) return null;

  // Editing a card from review: the way back replaces the way to start over.
  if (returning) return (
    <Button size="xs" onClick={() => history.back()}>
      <ArrowLeft />
      Back to review
    </Button>
  );

  const counts = forModule(moduleId);
  const due = (part: { learning: number; review: number; new: number }) => part.learning + part.review + part.new;
  // With cards due, start this module's review straight away; back returns here.
  const startNow = due(counts) + (counts.laterToday ? due(counts.laterToday) : 0) > 0;
  return (
    <Button
      size="xs"
      variant="ghost"
      className="text-muted-foreground"
      nativeButton={false}
      render={startNow
        ? <Link to="/review" search={{ module: moduleId, today: true }} state={{ reviewFromNote: true }} />
        : <Link to="/review" search={{ module: moduleId }} />}
    >
      Review
      <CardCounts counts={counts} />
    </Button>
  );
}
