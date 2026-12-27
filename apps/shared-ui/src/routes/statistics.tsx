import { createFileRoute } from "@tanstack/react-router";
import { prepareStatistics, Statistics } from "@/components/statistics";
import { flushCardSyncs } from "@/lib/card-sync";
import { PERIODS, type PeriodId } from "@/lib/statistics";

type StatisticsSearch = { module?: string; period?: PeriodId; due?: 90 };

export const Route = createFileRoute("/statistics")({
  // Cards just typed in a note are counted.
  beforeLoad: async ({ search }) => {
    await flushCardSyncs();
    await prepareStatistics(search.module);
  },
  validateSearch: (search: Record<string, unknown>): StatisticsSearch => ({
    ...(typeof search.module === "string" ? { module: search.module } : {}),
    ...(PERIODS.some(period => period.id === search.period) ? { period: search.period as PeriodId } : {}),
    ...(search.due === 90 ? { due: 90 as const } : {}),
  }),
  component: Statistics,
});
