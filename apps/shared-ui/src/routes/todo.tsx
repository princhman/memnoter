import { createFileRoute } from "@tanstack/react-router";
import { TodoPage } from "@/components/todo/page";

export const Route = createFileRoute("/todo")({
  validateSearch: (search: Record<string, unknown>): { module?: string; view?: "today" } => ({
    ...typeof search.module === "string" ? { module: search.module } : {},
    ...search.view === "today" ? { view: "today" as const } : {},
  }),
  component: Todo,
});

function Todo() {
  const { module: moduleId, view } = Route.useSearch();
  return <TodoPage key={`${moduleId ?? ""}:${view ?? ""}`} moduleId={moduleId} onlyToday={view === "today"} />;
}
