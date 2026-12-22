import { createFileRoute } from "@tanstack/react-router";
import { TodoPage } from "@/components/todo/page";

export const Route = createFileRoute("/todo")({
  validateSearch: (search: Record<string, unknown>): { module?: string } =>
    typeof search.module === "string" ? { module: search.module } : {},
  component: Todo,
});

function Todo() {
  const { module: moduleId } = Route.useSearch();
  return <TodoPage key={moduleId ?? ""} moduleId={moduleId} />;
}
