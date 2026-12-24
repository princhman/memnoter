import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useSelector } from "@tanstack/react-store";
import { listDocuments, type DocumentRecord } from "./documents";
import { appStore } from "./store";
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
  // Saved pages are part of References: nothing of it shows while that is off.
  const references = useSelector(appStore, state => state.references);
  const select = useCallback((docs: DocumentRecord[]) => references ? docs : docs.filter(doc => doc.kind !== "webpage"), [references]);
  return useQuery({ queryKey: moduleId === undefined ? documentsKey : [...documentsKey, moduleId], queryFn: () => listDocuments({ moduleId }), select });
}
