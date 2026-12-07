import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSelector } from "@tanstack/react-store";
import { syncedFilesStore } from "./sync/file-requests";
import { listDocuments } from "./documents";
import { call } from "./backend";
export const documentsKey = ["documents"];
export const documentOwnershipMovesKey = ["document-ownership-moves"];
export function useDocumentOwnershipMoves() {
  return useQuery({
    queryKey: documentOwnershipMovesKey,
    queryFn: () => call<boolean>("document_ownership_moves_enabled"),
    staleTime: Infinity,
    retry: false,
  }).data === true;
}
export function useDocuments(moduleId?: string) {
  const version = useSelector(syncedFilesStore, state => state.version);
  const client = useQueryClient();
  useEffect(() => { void client.invalidateQueries({ queryKey: documentsKey }); }, [client, version]);
  return useQuery({ queryKey: moduleId === undefined ? documentsKey : [...documentsKey, moduleId], queryFn: () => listDocuments({ moduleId }) });
}
