import { createFileRoute } from "@tanstack/react-router";
import { CardBrowser } from "@/components/cards/card-browser";
import { importedCards } from "@/components/cards/card-browser-state";
import { Button } from "@/components/ui/button";
import { flushCardSyncs } from "@/lib/card-sync";
import { prepareCardBrowser } from "@/components/cards/use-browse-cards";

export const Route = createFileRoute("/cards")({
  beforeLoad: async ({ search: { module, imported } }) => {
    await flushCardSyncs();
    const cardIds = imported ? importedCards(imported) : undefined;
    if (!imported || cardIds) await prepareCardBrowser(module, imported ? `import:${imported}` : module, cardIds);
  },
  validateSearch: (search: Record<string, unknown>): { module?: string; imported?: string } =>
    typeof search.imported === "string" ? { imported: search.imported } :
      typeof search.module === "string" ? { module: search.module } : {},
  component: Cards,
});

function Cards() {
  const { module, imported } = Route.useSearch();
  const navigate = Route.useNavigate();
  const showAll = () => void navigate({ search: {} });
  const cardIds = imported ? importedCards(imported) : undefined;
  if (imported && !cardIds) return <div className="cards-empty">
    <p>This import view has expired</p>
    <Button variant="secondary" size="sm" onClick={showAll}>Show all cards</Button>
  </div>;
  const scope = imported ? `import:${imported}` : module;
  return <CardBrowser key={scope ?? ""} moduleId={module} scope={scope} cardIds={cardIds} showAll={showAll} />;
}
