import { useOpenModuleId } from "@/lib/open-module";
import { Link, useLocation } from "@tanstack/react-router";
import { useModulePage } from "@/lib/store";
import { Button } from "@/components/ui/button";
import { useDueCounts } from "@/lib/card-sync";
import { CardCounts } from "@/components/card-counts";

// Reviews the open module's cards; shown beside the breadcrumbs.
export function ModuleReviewButton() {
  const moduleId = useOpenModuleId();
  const { forModule } = useDueCounts();
  const modulePage = useModulePage(moduleId);
  const pathname = useLocation({ select: location => location.pathname });
  // Flashcard review has nothing to do with questions or worksheets.
  if (!moduleId || pathname === "/questions" || (modulePage === "questions" && pathname === `/${moduleId}`)) return null;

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
