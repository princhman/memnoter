import { useOpenModuleId } from "@/lib/open-module";
import { Link, useLocation } from "@tanstack/react-router";
import { useModulePage } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { useDueCounts } from "@/lib/card-sync";
import { CardCounts } from "@/components/card-counts";
import { useParkedReview } from "@/lib/review-resume";
import { ArrowLeft } from "lucide-react";

// Reviews the open module's cards; shown beside the breadcrumbs.
export function ModuleReviewButton() {
  const moduleId = useOpenModuleId();
  const { forModule } = useDueCounts();
  const modulePage = useModulePage(moduleId);
  const pathname = useLocation({ select: location => location.pathname });
  const parked = useParkedReview(moduleId);
  // Flashcard review has nothing to do with questions or worksheets.
  if (!moduleId || pathname === "/questions" || (modulePage === "questions" && pathname === `/${moduleId}`)) return null;

  // Editing a card from review: the way back replaces the way to start over.
  if (parked) return (
    <Button size="xs" nativeButton={false} render={<Link to="/review" search={parked.scope ? { module: parked.scope } : {}} />}>
      <ArrowLeft />
      Back to review
    </Button>
  );

  return (
    <Button
      size="xs"
      variant="ghost"
      className="text-muted-foreground"
      nativeButton={false}
      render={<Link to="/review" search={{ module: moduleId }} />}
    >
      Review
      <CardCounts counts={forModule(moduleId)} />
    </Button>
  );
}
