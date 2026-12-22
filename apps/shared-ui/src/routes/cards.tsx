import { createFileRoute } from "@tanstack/react-router";
import { CardBrowser } from "@/components/cards/card-browser";
import { flushCardSyncs } from "@/lib/card-sync";

declare module "@tanstack/react-router" {
  interface HistoryState {
    returnToCards?: boolean;
  }
}

export const Route = createFileRoute("/cards")({
  beforeLoad: () => flushCardSyncs(),
  validateSearch: (search: Record<string, unknown>): { module?: string } =>
    typeof search.module === "string" ? { module: search.module } : {},
  component: Cards,
});

function Cards() {
  const { module } = Route.useSearch();
  return <CardBrowser key={module ?? ""} moduleId={module} />;
}
