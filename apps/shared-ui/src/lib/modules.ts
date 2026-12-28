import { useQuery } from "@tanstack/react-query";
import { call, isWebHost } from "./backend";
import { queryClient } from "./query-client";
import type { Module } from "./types";

export const modulesKey = ["modules"] as const;
export const modulesQuery = { queryKey: modulesKey, queryFn: () => call<Module[]>("modules") };
export function useModules(options: { enabled?: boolean } = {}) {
  // One browser Worker owns all writes. Local edits and sync invalidate
  // this list explicitly, including after the complete catch-up replay.
  return useQuery({ ...modulesQuery, staleTime: isWebHost() ? Infinity : 0, ...options });
}
export const modulesCache = {
  patch(patch: (modules: Module[]) => Module[]) {
    queryClient.setQueryData<Module[]>(modulesKey, modules => modules && patch(modules));
  },
  rename(id: string, name: string) {
    modulesCache.patch(modules => modules.map(module => module.id === id ? { ...module, name } : module));
  },
  remove(id: string) {
    modulesCache.patch(modules => modules.filter(module => module.id !== id));
  },
  invalidate() { return queryClient.invalidateQueries({ queryKey: modulesKey }); },
};
