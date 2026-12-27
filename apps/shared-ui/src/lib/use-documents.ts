import { useQuery } from "@tanstack/react-query";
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
  return useQuery({ queryKey: moduleId === undefined ? documentsKey : [...documentsKey, moduleId], queryFn: () => listDocuments({ moduleId }) });
}
