import { useQuery } from "@tanstack/react-query";
import { getVersion } from "@tauri-apps/api/app";
import { capabilities } from "./backend";

export function useAppVersion(enabled = true) {
  return useQuery({
    queryKey: ["app-version"],
    queryFn: getVersion,
    enabled: enabled && capabilities.appVersion,
    staleTime: Infinity,
  }).data;
}
